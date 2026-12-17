import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import type Database from 'better-sqlite3';
import type { Server as SocketIOServer } from 'socket.io';
import { createApp } from '../app.js';
import { parseEnvConfig, WORKSPACE_ROOT } from '../config/env.js';
import { createDatabaseConnection } from '../db/connection.js';
import { AI_ASSISTANT_USER_ID, initializeSchema } from '../db/schema.js';
import {
  AiClientService,
  extractGroupAiQuery,
  splitReplyIntoChunks,
} from '../services/aiClientService.js';
import { createSocketServer, SOCKET_EVENTS } from '../socket/index.js';

const CLIENT_ORIGIN = 'http://localhost:5173';

interface ClientSocketLike {
  on: (ev: string, fn: (...args: unknown[]) => void) => ClientSocketLike;
  once: (ev: string, fn: (...args: unknown[]) => void) => ClientSocketLike;
  emit: (ev: string, ...args: unknown[]) => ClientSocketLike;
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

describe('Stage 4: AI Service Node.js Integration, Streaming Chunks, @ai Group Trigger & Timeout Resilience', () => {
  let db: Database.Database;
  let chatServer: http.Server;
  let ioServer: SocketIOServer;
  let mockAiServer: http.Server;
  let chatBaseUrl: string;
  let aiInternalToken: string;
  let ioClient: IoClientFactory;

  let aiDelayMs = 0;
  let aiForceError = false;
  let lastAiRequest: {
    token: string | undefined;
    body: { message: string; history: Array<{ role: string; text: string }> };
  } | null = null;
  let aiCallCount = 0;

  let userA: { accessToken: string; user: { id: string; username: string } };
  let userB: { accessToken: string; user: { id: string; username: string } };
  let aiConvId: string;
  let groupConvId: string;

  before(async () => {
    ioClient = await loadSocketClientFactory();
    aiInternalToken = crypto.randomBytes(32).toString('hex');

    // Local mock AI HTTP server to verify exact token, payload, streaming & timeout behavior
    mockAiServer = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/predict') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          aiCallCount += 1;
          const raw = Buffer.concat(chunks).toString('utf8');
          const tokenHeader =
            typeof req.headers['x-internal-token'] === 'string'
              ? req.headers['x-internal-token']
              : undefined;
          lastAiRequest = {
            token: tokenHeader,
            body: JSON.parse(raw) as {
              message: string;
              history: Array<{ role: string; text: string }>;
            },
          };

          const respond = () => {
            if (tokenHeader !== aiInternalToken) {
              res.writeHead(401, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ detail: 'Unauthorized' }));
              return;
            }
            if (aiForceError) {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ detail: 'Simulated internal error' }));
              return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                intent: 'how_create_group',
                confidence: 0.9123,
                reply:
                  'Để tạo nhóm mới trong Messener Fake bạn bấm nút Tạo nhóm mới ở cột bên trái nhé!',
                fallback: false,
                suggestions: [],
              })
            );
          };

          if (aiDelayMs > 0) {
            setTimeout(respond, aiDelayMs);
          } else {
            respond();
          }
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockAiServer.listen(0, '127.0.0.1', () => resolve()));
    const aiAddr = mockAiServer.address() as AddressInfo;

    const config = parseEnvConfig({
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '3001',
      CLIENT_ORIGIN,
      DATABASE_PATH: ':memory:',
      UPLOADS_DIR: './server/uploads',
      JWT_ACCESS_SECRET: crypto.randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: crypto.randomBytes(32).toString('hex'),
      AI_INTERNAL_TOKEN: aiInternalToken,
      MESSAGE_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
      MESSAGE_ENCRYPTION_KEY_ID: 'v1',
      AI_SERVICE_URL: `http://127.0.0.1:${aiAddr.port}`,
    });

    db = createDatabaseConnection(':memory:');
    initializeSchema(db);
    const ctx = createApp({ db, config, disableRateLimit: true });

    // Use a fast timeout (250ms) and fast chunk delay (5ms) for snappy deterministic tests
    const testAiClient = new AiClientService({
      config,
      messageService: ctx.messageService,
      timeoutMs: 250,
      chunkDelayMinMs: 5,
      chunkDelayMaxMs: 10,
    });

    chatServer = http.createServer(ctx.app);
    ioServer = createSocketServer({
      httpServer: chatServer,
      config,
      authService: ctx.authService,
      conversationService: ctx.conversationService,
      messageService: ctx.messageService,
      presenceService: ctx.presenceService,
      aiClientService: testAiClient,
    });
    ctx.attachIo(ioServer);

    await new Promise<void>((resolve) => chatServer.listen(0, '127.0.0.1', () => resolve()));
    const chatAddr = chatServer.address() as AddressInfo;
    chatBaseUrl = `http://127.0.0.1:${chatAddr.port}`;

    const reg = async (username: string, displayName: string) => {
      const r = await fetch(`${chatBaseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: CLIENT_ORIGIN },
        body: JSON.stringify({ username, displayName, password: 'MatKhauAnToan123!' }),
      });
      assert.equal(r.status, 201);
      return (await r.json()) as { accessToken: string; user: { id: string; username: string } };
    };

    userA = await reg('ai_user_a', 'An AI');
    userB = await reg('ai_user_b', 'Bình AI');

    // Find A's auto-created AI Assistant conversation
    const convsRes = await fetch(`${chatBaseUrl}/api/conversations`, {
      headers: { Authorization: `Bearer ${userA.accessToken}` },
    });
    const convsData = (await convsRes.json()) as {
      conversations: Array<{ id: string; type: string }>;
    };
    const aiConv = convsData.conversations.find((c) => c.type === 'ai');
    assert.ok(aiConv);
    aiConvId = aiConv.id;

    // Create a group with A & B
    const grpRes = await fetch(`${chatBaseUrl}/api/conversations/group`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.accessToken}`,
      },
      body: JSON.stringify({ name: 'Nhóm Thử AI', memberIds: [userB.user.id] }),
    });
    assert.equal(grpRes.status, 201);
    const grpData = (await grpRes.json()) as { conversation: { id: string } };
    groupConvId = grpData.conversation.id;
  });

  after(async () => {
    await new Promise<void>((resolve) => ioServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockAiServer.close(() => resolve()));
    db.close();
  });

  it('extracts @ai mention case-insensitively and splits replies into 3-5 word chunks losslessly', () => {
    assert.equal(extractGroupAiQuery('chào cả nhóm nhé'), null);
    assert.equal(extractGroupAiQuery('email la user@air.com'), null);
    assert.equal(extractGroupAiQuery('@ai làm sao tạo nhóm'), 'làm sao tạo nhóm');
    assert.equal(extractGroupAiQuery('hỏi @AI đổi avatar ở đâu'), 'hỏi đổi avatar ở đâu');
    assert.equal(extractGroupAiQuery('@ai'), 'trợ giúp');

    const text = 'Một hai ba bốn năm sáu bảy tám chín mười mười-một';
    const chunks = splitReplyIntoChunks(text);
    assert.ok(chunks.length >= 2);
    assert.equal(chunks.join(''), text);
  });

  it('streams ai:chunk -> ai:done in AI conversation with X-Internal-Token and encrypts AI message in SQLite', async () => {
    aiDelayMs = 0;
    aiForceError = false;

    const socketA = await new Promise<ClientSocketLike>((resolve, reject) => {
      const s = ioClient(chatBaseUrl, {
        transports: ['websocket'],
        reconnection: false,
        extraHeaders: { Origin: CLIENT_ORIGIN },
        auth: { token: userA.accessToken },
      });
      s.once('connect', () => resolve(s));
      s.once('connect_error', reject);
    });

    const receivedChunks: string[] = [];
    socketA.on(SOCKET_EVENTS.AI_CHUNK, (payload) => {
      const p = payload as { conversationId: string; chunk: string };
      if (p.conversationId === aiConvId) {
        receivedChunks.push(p.chunk);
      }
    });

    const donePromise = new Promise<{
      conversationId: string;
      messageId: string;
      content: string;
      intent: string;
      confidence: number;
    }>((resolve) => {
      socketA.once(SOCKET_EVENTS.AI_DONE, (p) =>
        resolve(
          p as {
            conversationId: string;
            messageId: string;
            content: string;
            intent: string;
            confidence: number;
          }
        )
      );
    });

    socketA.emit(SOCKET_EVENTS.MESSAGE_SEND, {
      conversationId: aiConvId,
      content: 'làm sao tạo nhóm',
    });

    const doneEvt = await donePromise;
    assert.equal(doneEvt.conversationId, aiConvId);
    assert.equal(doneEvt.intent, 'how_create_group');
    assert.ok(doneEvt.confidence > 0.9);
    assert.ok(receivedChunks.length >= 2);
    assert.equal(receivedChunks.join(''), doneEvt.content);

    // Verify Node sent X-Internal-Token to AI Service
    assert.equal(lastAiRequest?.token, aiInternalToken);
    assert.equal(lastAiRequest?.body.message, 'làm sao tạo nhóm');

    // Verify saved AI reply in SQLite is encrypted (no plaintext)
    const rawAiRow = db
      .prepare(
        `SELECT sender_id, type, content_ciphertext, content_iv, content_auth_tag
         FROM messages WHERE id = ?`
      )
      .get(doneEvt.messageId) as {
      sender_id: string;
      type: string;
      content_ciphertext: Buffer;
      content_iv: Buffer;
      content_auth_tag: Buffer;
    };
    assert.equal(rawAiRow.sender_id, AI_ASSISTANT_USER_ID);
    assert.equal(rawAiRow.type, 'ai');
    assert.equal(rawAiRow.content_iv.length, 12);
    assert.equal(rawAiRow.content_auth_tag.length, 16);
    assert.equal(rawAiRow.content_ciphertext.toString('utf8').includes('Messener Fake'), false);

    socketA.disconnect();
  });

  it('triggers AI in group chats ONLY when @ai is mentioned and strips @ai before calling model', async () => {
    aiDelayMs = 0;
    aiForceError = false;
    const countBefore = aiCallCount;

    const socketA = await new Promise<ClientSocketLike>((resolve, reject) => {
      const s = ioClient(chatBaseUrl, {
        transports: ['websocket'],
        reconnection: false,
        extraHeaders: { Origin: CLIENT_ORIGIN },
        auth: { token: userA.accessToken },
      });
      s.once('connect', () => resolve(s));
      s.once('connect_error', reject);
    });

    // Normal group message without @ai -> must NOT call AI
    await new Promise<void>((resolve) => {
      socketA.emit(
        SOCKET_EVENTS.MESSAGE_SEND,
        { conversationId: groupConvId, content: 'Chào Bình trong nhóm nhé' },
        () => resolve()
      );
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(aiCallCount, countBefore);

    // Group message WITH @AI -> calls AI with stripped text
    const donePromise = new Promise<{ conversationId: string; intent: string }>((resolve) => {
      socketA.once(SOCKET_EVENTS.AI_DONE, (p) =>
        resolve(p as { conversationId: string; intent: string })
      );
    });

    socketA.emit(SOCKET_EVENTS.MESSAGE_SEND, {
      conversationId: groupConvId,
      content: '@AI cách tạo nhóm mới',
    });

    const doneEvt = await donePromise;
    assert.equal(doneEvt.conversationId, groupConvId);
    assert.equal(aiCallCount, countBefore + 1);
    assert.equal(lastAiRequest?.body.message, 'cách tạo nhóm mới');

    socketA.disconnect();
  });

  it('emits friendly ai:error on timeout without blocking normal chat messages', async () => {
    aiDelayMs = 500; // Exceeds 250ms test timeout -> triggers AbortController timeout
    aiForceError = false;

    const socketA = await new Promise<ClientSocketLike>((resolve, reject) => {
      const s = ioClient(chatBaseUrl, {
        transports: ['websocket'],
        reconnection: false,
        extraHeaders: { Origin: CLIENT_ORIGIN },
        auth: { token: userA.accessToken },
      });
      s.once('connect', () => resolve(s));
      s.once('connect_error', reject);
    });

    const errorPromise = new Promise<{ conversationId: string; error: string }>((resolve) => {
      socketA.once(SOCKET_EVENTS.AI_ERROR, (p) =>
        resolve(p as { conversationId: string; error: string })
      );
    });

    const ack = await new Promise<{ ok: boolean }>((resolve) => {
      socketA.emit(
        SOCKET_EVENTS.MESSAGE_SEND,
        { conversationId: aiConvId, content: 'hỏi khi ai bị chậm' },
        (res: unknown) => resolve(res as { ok: boolean })
      );
    });
    // User's own message acks immediately without waiting for AI timeout!
    assert.equal(ack.ok, true);

    const errEvt = await errorPromise;
    assert.equal(errEvt.conversationId, aiConvId);
    assert.match(errEvt.error, /AI Assistant hiện không phản hồi/);
    assert.equal(errEvt.error.includes('127.0.0.1'), false);
    assert.equal(errEvt.error.includes(aiInternalToken), false);

    // Normal group message still delivers cleanly right away
    const groupAck = await new Promise<{ ok: boolean }>((resolve) => {
      socketA.emit(
        SOCKET_EVENTS.MESSAGE_SEND,
        { conversationId: groupConvId, content: 'Chat thường vẫn mượt mà' },
        (res: unknown) => resolve(res as { ok: boolean })
      );
    });
    assert.equal(groupAck.ok, true);

    socketA.disconnect();
  });
});
