import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import jwt from 'jsonwebtoken';
import type Database from 'better-sqlite3';
import type { Server as SocketIOServer } from 'socket.io';
import { createApp } from '../app.js';
import { parseEnvConfig, WORKSPACE_ROOT, type AppConfig } from '../config/env.js';
import { createDatabaseConnection } from '../db/connection.js';
import { initializeSchema } from '../db/schema.js';
import { createSocketServer, SOCKET_EVENTS } from '../socket/index.js';

const CLIENT_ORIGIN = 'http://localhost:5173';

interface ClientSocketLike {
  id?: string;
  connected: boolean;
  on: (event: string, listener: (...args: unknown[]) => void) => ClientSocketLike;
  once: (event: string, listener: (...args: unknown[]) => void) => ClientSocketLike;
  emit: (event: string, ...args: unknown[]) => ClientSocketLike;
  disconnect: () => ClientSocketLike;
}

type IoClientFactory = (url: string, opts?: Record<string, unknown>) => ClientSocketLike;

async function loadSocketClientFactory(): Promise<IoClientFactory> {
  const clientEntry = path.join(
    WORKSPACE_ROOT,
    'client',
    'node_modules',
    'socket.io-client',
    'build',
    'esm',
    'index.js'
  );
  const mod = (await import(pathToFileURL(clientEntry).href)) as { io: IoClientFactory };
  return mod.io;
}

async function registerUser(
  baseUrl: string,
  username: string,
  displayName: string
): Promise<{ accessToken: string; user: { id: string; username: string; displayName: string } }> {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: CLIENT_ORIGIN },
    body: JSON.stringify({
      username,
      displayName,
      password: 'MatKhauAnToan123!',
    }),
  });
  assert.equal(res.status, 201);
  return (await res.json()) as {
    accessToken: string;
    user: { id: string; username: string; displayName: string };
  };
}

function connectSocket(
  ioClient: IoClientFactory,
  baseUrl: string,
  token?: string
): Promise<ClientSocketLike> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(baseUrl, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: { Origin: CLIENT_ORIGIN },
      auth: token ? { token } : {},
    });

    const timeout = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Socket connect timeout'));
    }, 5000);

    socket.once('connect', () => {
      clearTimeout(timeout);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timeout);
      socket.disconnect();
      reject(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

describe('Socket.IO Auth, Realtime 1-1 Chat, Presence, Pagination, IDOR & Encryption at Rest', () => {
  let db: Database.Database;
  let config: AppConfig;
  let server: http.Server;
  let ioServer: SocketIOServer;
  let baseUrl: string;
  let ioClient: IoClientFactory;

  let userA: { accessToken: string; user: { id: string; username: string; displayName: string } };
  let userB: { accessToken: string; user: { id: string; username: string; displayName: string } };
  let userC: { accessToken: string; user: { id: string; username: string; displayName: string } };
  let directConvId: string;

  before(async () => {
    ioClient = await loadSocketClientFactory();
    config = parseEnvConfig({
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '3001',
      CLIENT_ORIGIN,
      DATABASE_PATH: ':memory:',
      UPLOADS_DIR: './server/uploads',
      JWT_ACCESS_SECRET: crypto.randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: crypto.randomBytes(32).toString('hex'),
      AI_INTERNAL_TOKEN: crypto.randomBytes(32).toString('hex'),
      MESSAGE_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
      MESSAGE_ENCRYPTION_KEY_ID: 'v1',
    });

    db = createDatabaseConnection(':memory:');
    initializeSchema(db);
    const ctx = createApp({ db, config, disableRateLimit: true });

    server = http.createServer(ctx.app);
    ioServer = createSocketServer({
      httpServer: server,
      config,
      authService: ctx.authService,
      conversationService: ctx.conversationService,
      messageService: ctx.messageService,
      presenceService: ctx.presenceService,
    });
    ctx.attachIo(ioServer);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    userA = await registerUser(baseUrl, 'chat_user_a', 'An Nguyễn');
    userB = await registerUser(baseUrl, 'chat_user_b', 'Bình Trần');
    userC = await registerUser(baseUrl, 'chat_user_c', 'Cường Lê');
  });

  after(async () => {
    await new Promise<void>((resolve) => ioServer.close(() => resolve()));
    db.close();
  });

  it('rejects Socket.IO handshake with missing, invalid, or expired JWT', async () => {
    await assert.rejects(() => connectSocket(ioClient, baseUrl), /UNAUTHORIZED/);
    await assert.rejects(() => connectSocket(ioClient, baseUrl, 'not.a.valid.jwt'), /UNAUTHORIZED/);

    const expiredToken = jwt.sign(
      { sub: userA.user.id, username: userA.user.username, tokenType: 'access' },
      config.jwtAccessSecret,
      { algorithm: 'HS256', expiresIn: -10 }
    );
    await assert.rejects(() => connectSocket(ioClient, baseUrl, expiredToken), /UNAUTHORIZED/);
  });

  it('creates 1-1 direct conversation, prevents duplicates/self-chat, and finds users via search', async () => {
    // Search users
    const searchRes = await fetch(`${baseUrl}/api/users/search?q=Bình`, {
      headers: { Authorization: `Bearer ${userA.accessToken}` },
    });
    assert.equal(searchRes.status, 200);
    const searchData = (await searchRes.json()) as { users: Array<{ id: string }> };
    assert.equal(searchData.users.some((u) => u.id === userB.user.id), true);

    // Self-chat must be rejected
    const selfRes = await fetch(`${baseUrl}/api/conversations/direct`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.accessToken}`,
      },
      body: JSON.stringify({ targetUserId: userA.user.id }),
    });
    assert.equal(selfRes.status, 400);

    // Create 1-1 direct conversation A <-> B
    const createRes = await fetch(`${baseUrl}/api/conversations/direct`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.accessToken}`,
      },
      body: JSON.stringify({ targetUserId: userB.user.id }),
    });
    assert.equal(createRes.status, 201);
    const createdData = (await createRes.json()) as { conversation: { id: string; type: string } };
    assert.equal(createdData.conversation.type, 'direct');
    directConvId = createdData.conversation.id;

    // Repeated direct creation from B returns same conversation
    const dupRes = await fetch(`${baseUrl}/api/conversations/direct`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userB.accessToken}`,
      },
      body: JSON.stringify({ targetUserId: userA.user.id }),
    });
    assert.equal(dupRes.status, 200);
    const dupData = (await dupRes.json()) as { conversation: { id: string } };
    assert.equal(dupData.conversation.id, directConvId);
  });

  it('delivers realtime 1-1 messages, deduplicates clientMessageId, broadcasts presence, and encrypts content in SQLite', async () => {
    const socketB = await connectSocket(ioClient, baseUrl, userB.accessToken);

    // Listen for userA coming online
    const onlinePromise = new Promise<{ userId: string; isOnline: boolean }>((resolve) => {
      socketB.on(SOCKET_EVENTS.PRESENCE_UPDATE, (payload) => {
        const p = payload as { userId: string; isOnline: boolean };
        if (p.userId === userA.user.id && p.isOnline) resolve(p);
      });
    });

    const socketA = await connectSocket(ioClient, baseUrl, userA.accessToken);
    const onlineEvt = await onlinePromise;
    assert.equal(onlineEvt.isOnline, true);

    const secretText = 'Chào Bình! Đây là tin nhắn mật cần mã hóa AES-256-GCM 🔐';
    const clientMessageId = 'optimistic-msg-1';

    const receivedPromise = new Promise<{ message: { id: string; content: string; status: string } }>(
      (resolve) => {
        socketB.once(SOCKET_EVENTS.MESSAGE_NEW, (payload) => {
          resolve(payload as { message: { id: string; content: string; status: string } });
        });
      }
    );

    const ack1 = await new Promise<{ ok: boolean; message: { id: string; content: string } }>(
      (resolve) => {
        socketA.emit(
          SOCKET_EVENTS.MESSAGE_SEND,
          {
            conversationId: directConvId,
            content: secretText,
            clientMessageId,
          },
          (res: unknown) => resolve(res as { ok: boolean; message: { id: string; content: string } })
        );
      }
    );

    assert.equal(ack1.ok, true);
    assert.equal(ack1.message.content, secretText);

    const received = await receivedPromise;
    assert.equal(received.message.id, ack1.message.id);
    assert.equal(received.message.content, secretText);
    assert.equal(received.message.status, 'delivered');

    // Duplicate clientMessageId should deduplicate and return the same message ID
    const ackDup = await new Promise<{
      ok: boolean;
      deduplicated: boolean;
      message: { id: string };
    }>((resolve) => {
      socketA.emit(
        SOCKET_EVENTS.MESSAGE_SEND,
        {
          conversationId: directConvId,
          content: secretText,
          clientMessageId,
        },
        (res: unknown) =>
          resolve(res as { ok: boolean; deduplicated: boolean; message: { id: string } })
      );
    });
    assert.equal(ackDup.ok, true);
    assert.equal(ackDup.deduplicated, true);
    assert.equal(ackDup.message.id, ack1.message.id);

    // Verify SQLite row does NOT contain plaintext
    const rawRow = db
      .prepare('SELECT content_ciphertext, content_iv, content_auth_tag FROM messages WHERE id = ?')
      .get(ack1.message.id) as {
      content_ciphertext: Buffer;
      content_iv: Buffer;
      content_auth_tag: Buffer;
    };
    assert.equal(rawRow.content_iv.length, 12);
    assert.equal(rawRow.content_auth_tag.length, 16);
    assert.equal(rawRow.content_ciphertext.toString('utf8').includes('tin nhắn mật'), false);

    // Verify offline presence update when A disconnects
    const offlinePromise = new Promise<{ userId: string; isOnline: boolean; lastSeenAt: number }>(
      (resolve) => {
        socketB.on(SOCKET_EVENTS.PRESENCE_UPDATE, (payload) => {
          const p = payload as { userId: string; isOnline: boolean; lastSeenAt: number };
          if (p.userId === userA.user.id && !p.isOnline) resolve(p);
        });
      }
    );
    socketA.disconnect();
    const offlineEvt = await offlinePromise;
    assert.equal(offlineEvt.isOnline, false);
    assert.equal(typeof offlineEvt.lastSeenAt, 'number');

    socketB.disconnect();
  });

  it('blocks IDOR attempts from non-member User C across REST and Socket.IO', async () => {
    const convRes = await fetch(`${baseUrl}/api/conversations/${directConvId}`, {
      headers: { Authorization: `Bearer ${userC.accessToken}` },
    });
    assert.equal(convRes.status, 403);

    const msgsRes = await fetch(`${baseUrl}/api/conversations/${directConvId}/messages`, {
      headers: { Authorization: `Bearer ${userC.accessToken}` },
    });
    assert.equal(msgsRes.status, 403);

    const socketC = await connectSocket(ioClient, baseUrl, userC.accessToken);
    const sendAck = await new Promise<{ ok: boolean; code: string }>((resolve) => {
      socketC.emit(
        SOCKET_EVENTS.MESSAGE_SEND,
        { conversationId: directConvId, content: 'Truy cập trái phép' },
        (res: unknown) => resolve(res as { ok: boolean; code: string })
      );
    });
    assert.equal(sendAck.ok, false);
    assert.equal(sendAck.code, 'FORBIDDEN');
    socketC.disconnect();
  });

  it('enforces per-socket message rate limiting and paginates message history cleanly without duplicates', async () => {
    const socketA = await connectSocket(ioClient, baseUrl, userA.accessToken);

    // Send 20 messages within the rate limit window -> all succeed
    for (let i = 1; i <= 20; i += 1) {
      const ack = await new Promise<{ ok: boolean; code?: string }>((resolve) => {
        socketA.emit(
          SOCKET_EVENTS.MESSAGE_SEND,
          { conversationId: directConvId, content: `Tin nhắn số ${i}` },
          (res: unknown) => resolve(res as { ok: boolean; code?: string })
        );
      });
      assert.equal(ack.ok, true);
    }

    // 21st rapid message on the same socket must be rate-limited
    const rateLimitedAck = await new Promise<{ ok: boolean; code?: string }>((resolve) => {
      socketA.emit(
        SOCKET_EVENTS.MESSAGE_SEND,
        { conversationId: directConvId, content: 'Quá tốc độ' },
        (res: unknown) => resolve(res as { ok: boolean; code?: string })
      );
    });
    assert.equal(rateLimitedAck.ok, false);
    assert.equal(rateLimitedAck.code, 'RATE_LIMITED');
    socketA.disconnect();

    // Reconnect a fresh socket to send 12 more messages (total 33 in directConvId)
    const socketA2 = await connectSocket(ioClient, baseUrl, userA.accessToken);
    for (let i = 21; i <= 32; i += 1) {
      const ack = await new Promise<{ ok: boolean }>((resolve) => {
        socketA2.emit(
          SOCKET_EVENTS.MESSAGE_SEND,
          { conversationId: directConvId, content: `Tin nhắn số ${i}` },
          (res: unknown) => resolve(res as { ok: boolean })
        );
      });
      assert.equal(ack.ok, true);
    }
    socketA2.disconnect();

    const page1Res = await fetch(`${baseUrl}/api/conversations/${directConvId}/messages?limit=20`, {
      headers: { Authorization: `Bearer ${userA.accessToken}` },
    });
    assert.equal(page1Res.status, 200);
    const page1 = (await page1Res.json()) as {
      messages: Array<{ id: string; createdAt: number; content: string }>;
      hasMore: boolean;
    };
    assert.equal(page1.messages.length, 20);
    assert.equal(page1.hasMore, true);

    const oldest = page1.messages[0]!;
    const page2Res = await fetch(
      `${baseUrl}/api/conversations/${directConvId}/messages?limit=20&before=${oldest.createdAt}&beforeId=${oldest.id}`,
      {
        headers: { Authorization: `Bearer ${userA.accessToken}` },
      }
    );
    assert.equal(page2Res.status, 200);
    const page2 = (await page2Res.json()) as {
      messages: Array<{ id: string; createdAt: number; content: string }>;
      hasMore: boolean;
    };
    assert.equal(page2.messages.length, 13);
    assert.equal(page2.hasMore, false);

    // Confirm zero overlap across pages
    const ids = new Set([...page1.messages.map((m) => m.id), ...page2.messages.map((m) => m.id)]);
    assert.equal(ids.size, 33);
  });
});
