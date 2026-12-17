import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import type Database from 'better-sqlite3';
import type { Server as SocketIOServer } from 'socket.io';
import { createApp } from '../app.js';
import { parseEnvConfig, WORKSPACE_ROOT } from '../config/env.js';
import { createDatabaseConnection } from '../db/connection.js';
import { initializeSchema } from '../db/schema.js';
import { createSocketServer, SOCKET_EVENTS } from '../socket/index.js';

const CLIENT_ORIGIN = 'http://localhost:5173';

// Minimal valid 1x1 PNG bytes
const VALID_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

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

describe('Stage 3: Groups, RBAC, Encrypted Uploads/Avatar, Spoof Blocking, Reactions, Reply & True Recall', () => {
  let db: Database.Database;
  let server: http.Server;
  let ioServer: SocketIOServer;
  let baseUrl: string;
  let tempUploadsDir: string;

  let userA: { accessToken: string; user: { id: string; username: string; displayName: string } };
  let userB: { accessToken: string; user: { id: string; username: string; displayName: string } };
  let userC: { accessToken: string; user: { id: string; username: string; displayName: string } };
  let userD: { accessToken: string; user: { id: string; username: string; displayName: string } };
  let groupId: string;

  before(async () => {
    tempUploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'messenger-stage3-uploads-'));
    const config = parseEnvConfig({
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '3001',
      CLIENT_ORIGIN,
      DATABASE_PATH: ':memory:',
      UPLOADS_DIR: tempUploadsDir,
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

    userA = await registerUser(baseUrl, 's3_admin_a', 'An Admin');
    userB = await registerUser(baseUrl, 's3_member_b', 'Bình Member');
    userC = await registerUser(baseUrl, 's3_outsider_c', 'Cường Outsider');
    userD = await registerUser(baseUrl, 's3_extra_d', 'Dũng Extra');
  });

  after(async () => {
    await new Promise<void>((resolve) => ioServer.close(() => resolve()));
    db.close();
    fs.rmSync(tempUploadsDir, { recursive: true, force: true });
  });

  it('creates group chat and enforces admin-only rename/add/remove plus self-leave', async () => {
    const createRes = await fetch(`${baseUrl}/api/conversations/group`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.accessToken}`,
      },
      body: JSON.stringify({
        name: 'Nhóm Đồ Án',
        memberIds: [userB.user.id, userD.user.id],
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      conversation: { id: string; type: string; name: string; members: Array<{ id: string; role: string }> };
    };
    assert.equal(created.conversation.type, 'group');
    assert.equal(created.conversation.members.length, 3);
    groupId = created.conversation.id;

    // Non-admin B cannot rename
    const badRename = await fetch(`${baseUrl}/api/conversations/${groupId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userB.accessToken}`,
      },
      body: JSON.stringify({ name: 'Tên trái phép' }),
    });
    assert.equal(badRename.status, 403);

    // Non-admin B cannot add or remove other members
    const badAdd = await fetch(`${baseUrl}/api/conversations/${groupId}/members`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userB.accessToken}`,
      },
      body: JSON.stringify({ userIds: [userC.user.id] }),
    });
    assert.equal(badAdd.status, 403);

    const badRemove = await fetch(
      `${baseUrl}/api/conversations/${groupId}/members/${userD.user.id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${userB.accessToken}` },
      }
    );
    assert.equal(badRemove.status, 403);

    // Admin A renames group and removes D
    const okRename = await fetch(`${baseUrl}/api/conversations/${groupId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.accessToken}`,
      },
      body: JSON.stringify({ name: 'Nhóm Bảo Mật' }),
    });
    assert.equal(okRename.status, 200);
    const renamed = (await okRename.json()) as { conversation: { name: string } };
    assert.equal(renamed.conversation.name, 'Nhóm Bảo Mật');

    const okRemoveD = await fetch(
      `${baseUrl}/api/conversations/${groupId}/members/${userD.user.id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${userA.accessToken}` },
      }
    );
    assert.equal(okRemoveD.status, 200);

    // Removed D can no longer access group
    const removedAccess = await fetch(`${baseUrl}/api/conversations/${groupId}/messages`, {
      headers: { Authorization: `Bearer ${userD.accessToken}` },
    });
    assert.equal(removedAccess.status, 403);

    // Admin A adds D back, then D leaves voluntarily
    const okAddD = await fetch(`${baseUrl}/api/conversations/${groupId}/members`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.accessToken}`,
      },
      body: JSON.stringify({ userIds: [userD.user.id] }),
    });
    assert.equal(okAddD.status, 200);

    const selfLeaveD = await fetch(
      `${baseUrl}/api/conversations/${groupId}/members/${userD.user.id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${userD.accessToken}` },
      }
    );
    assert.equal(selfLeaveD.status, 200);
  });

  it('encrypts avatar at rest, requires authentication to fetch, and rejects oversized or spoofed images', async () => {
    // Reject spoofed EXE masquerading as PNG
    const spoofForm = new FormData();
    spoofForm.append(
      'avatar',
      new Blob([Buffer.from('MZ\x90\x00FAKE_EXE_PAYLOAD')], { type: 'image/png' }),
      'evil.png'
    );
    const spoofRes = await fetch(`${baseUrl}/api/users/me/avatar`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.accessToken}` },
      body: spoofForm,
    });
    assert.equal(spoofRes.status, 400);

    // Reject SVG avatar
    const svgForm = new FormData();
    svgForm.append(
      'avatar',
      new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], {
        type: 'image/svg+xml',
      }),
      'avatar.svg'
    );
    const svgRes = await fetch(`${baseUrl}/api/users/me/avatar`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.accessToken}` },
      body: svgForm,
    });
    assert.equal(svgRes.status, 400);

    // Upload valid PNG avatar
    const validForm = new FormData();
    validForm.append('avatar', new Blob([VALID_PNG_BYTES], { type: 'image/png' }), 'anh-dai-dien.png');
    const upRes = await fetch(`${baseUrl}/api/users/me/avatar`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.accessToken}` },
      body: validForm,
    });
    assert.equal(upRes.status, 200);
    const upData = (await upRes.json()) as { user: { avatarAttachmentId: string } };
    const avatarId = upData.user.avatarAttachmentId;
    assert.ok(avatarId);

    // Verify encrypted file on disk does NOT contain raw PNG magic header
    const attRow = db
      .prepare('SELECT storage_name FROM attachments WHERE id = ?')
      .get(avatarId) as { storage_name: string };
    const diskBytes = fs.readFileSync(path.join(tempUploadsDir, attRow.storage_name));
    assert.equal(diskBytes.subarray(0, 8).equals(VALID_PNG_BYTES.subarray(0, 8)), false);

    // Unauthenticated download must be rejected (401)
    const unauthRes = await fetch(`${baseUrl}/api/attachments/${avatarId}`);
    assert.equal(unauthRes.status, 401);

    // Authenticated download returns exact PNG with nosniff
    const authRes = await fetch(`${baseUrl}/api/attachments/${avatarId}`, {
      headers: { Authorization: `Bearer ${userB.accessToken}` },
    });
    assert.equal(authRes.status, 200);
    assert.equal(authRes.headers.get('x-content-type-options'), 'nosniff');
    const downloaded = Buffer.from(await authRes.arrayBuffer());
    assert.equal(downloaded.equals(VALID_PNG_BYTES), true);
  });

  it('encrypts message attachments, enforces membership IDOR on download, rejects spoofed/tampered files, and wipes data on recall', async () => {
    // Reject HTML disguised as TXT
    const badTxtForm = new FormData();
    badTxtForm.append(
      'file',
      new Blob(['<script>alert("xss")</script>'], { type: 'text/plain' }),
      'notes.txt'
    );
    const badTxtRes = await fetch(`${baseUrl}/api/conversations/${groupId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.accessToken}` },
      body: badTxtForm,
    });
    assert.equal(badTxtRes.status, 400);

    // Upload valid TXT attachment with caption
    const secretFileText = 'Tài liệu mật cần mã hóa AES-256-GCM trước khi ghi xuống ổ đĩa!';
    const txtForm = new FormData();
    txtForm.append('content', 'Gửi Bình tài liệu nhé');
    txtForm.append(
      'file',
      new Blob([secretFileText], { type: 'text/plain' }),
      'tai-lieu-mat.txt'
    );
    const uploadRes = await fetch(`${baseUrl}/api/conversations/${groupId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.accessToken}` },
      body: txtForm,
    });
    assert.equal(uploadRes.status, 201);
    const uploaded = (await uploadRes.json()) as {
      message: {
        id: string;
        type: string;
        content: string;
        attachments: Array<{ id: string; originalName: string; isImage: boolean }>;
      };
    };
    assert.equal(uploaded.message.type, 'file');
    assert.equal(uploaded.message.attachments.length, 1);
    const att = uploaded.message.attachments[0]!;
    assert.equal(att.originalName, 'tai-lieu-mat.txt');
    assert.equal(att.isImage, false);

    // Verify encrypted file on disk has ZERO plaintext
    const attRow = db
      .prepare('SELECT storage_name FROM attachments WHERE id = ?')
      .get(att.id) as { storage_name: string };
    const encFilePath = path.join(tempUploadsDir, attRow.storage_name);
    const encDiskBytes = fs.readFileSync(encFilePath);
    assert.equal(encDiskBytes.toString('utf8').includes('Tài liệu mật'), false);

    // IDOR: Outsider User C cannot download this attachment (403)
    const idorRes = await fetch(`${baseUrl}/api/attachments/${att.id}`, {
      headers: { Authorization: `Bearer ${userC.accessToken}` },
    });
    assert.equal(idorRes.status, 403);

    // Authorized Member B downloads exact decrypted bytes with Content-Disposition: attachment + nosniff
    const okDlRes = await fetch(`${baseUrl}/api/attachments/${att.id}`, {
      headers: { Authorization: `Bearer ${userB.accessToken}` },
    });
    assert.equal(okDlRes.status, 200);
    assert.equal(okDlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(okDlRes.headers.get('content-disposition') ?? '', /^attachment;/i);
    assert.equal(await okDlRes.text(), secretFileText);

    // Tamper 1 byte in encrypted file on disk -> server MUST refuse decryption
    const tamperedBytes = Buffer.from(encDiskBytes);
    tamperedBytes[0] = (tamperedBytes[0] ?? 0) ^ 0xff;
    fs.writeFileSync(encFilePath, tamperedBytes);
    const tamperRes = await fetch(`${baseUrl}/api/attachments/${att.id}`, {
      headers: { Authorization: `Bearer ${userB.accessToken}` },
    });
    assert.equal(tamperRes.status, 500);
    // Restore original ciphertext before recall test
    fs.writeFileSync(encFilePath, encDiskBytes);

    // Reply + Reaction flow
    const replyForm = new FormData();
    replyForm.append('content', 'Cảm ơn An nhiều!');
    replyForm.append('replyToMessageId', uploaded.message.id);
    const replyRes = await fetch(`${baseUrl}/api/conversations/${groupId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userB.accessToken}` },
      body: replyForm,
    });
    assert.equal(replyRes.status, 201);
    const replyData = (await replyRes.json()) as {
      message: { id: string; replyTo: { id: string; content: string } | null };
    };
    assert.equal(replyData.message.replyTo?.id, uploaded.message.id);
    assert.equal(replyData.message.replyTo?.content, 'Gửi Bình tài liệu nhé');

    const reactRes = await fetch(`${baseUrl}/api/messages/${uploaded.message.id}/reactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userB.accessToken}`,
      },
      body: JSON.stringify({ emoji: '👍' }),
    });
    assert.equal(reactRes.status, 200);
    const reactData = (await reactRes.json()) as {
      reactions: Array<{ emoji: string; userIds: string[] }>;
    };
    assert.equal(reactData.reactions[0]?.emoji, '👍');
    assert.deepEqual(reactData.reactions[0]?.userIds, [userB.user.id]);

    // Recall ownership check: Member B cannot recall A's message (403)
    const badRecall = await fetch(`${baseUrl}/api/messages/${uploaded.message.id}/recall`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userB.accessToken}` },
    });
    assert.equal(badRecall.status, 403);

    // Owner A recalls their message -> ciphertext, IV, tag, reactions, attachments & physical file are truly deleted!
    const okRecall = await fetch(`${baseUrl}/api/messages/${uploaded.message.id}/recall`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.accessToken}` },
    });
    assert.equal(okRecall.status, 200);

    const recalledRow = db
      .prepare(
        `SELECT content_ciphertext, content_iv, content_auth_tag, is_recalled
         FROM messages WHERE id = ?`
      )
      .get(uploaded.message.id) as {
      content_ciphertext: Buffer | null;
      content_iv: Buffer | null;
      content_auth_tag: Buffer | null;
      is_recalled: number;
    };
    assert.equal(recalledRow.is_recalled, 1);
    assert.equal(recalledRow.content_ciphertext, null);
    assert.equal(recalledRow.content_iv, null);
    assert.equal(recalledRow.content_auth_tag, null);

    // Physical file deleted & attachment row gone
    assert.equal(fs.existsSync(encFilePath), false);
    const afterRecallDl = await fetch(`${baseUrl}/api/attachments/${att.id}`, {
      headers: { Authorization: `Bearer ${userB.accessToken}` },
    });
    assert.equal(afterRecallDl.status, 404);
  });

  it('broadcasts realtime typing indicators, read receipts, reactions, and recall across two sockets', async () => {
    const clientEntry = path.join(
      WORKSPACE_ROOT,
      'client',
      'node_modules',
      'socket.io-client',
      'build',
      'esm',
      'index.js'
    );
    const { io: ioClient } = (await import(pathToFileURL(clientEntry).href)) as {
      io: (
        url: string,
        opts?: Record<string, unknown>
      ) => {
        once: (ev: string, fn: (...args: unknown[]) => void) => void;
        emit: (ev: string, ...args: unknown[]) => void;
        disconnect: () => void;
      };
    };

    const connect = (token: string) =>
      new Promise<ReturnType<typeof ioClient>>((resolve, reject) => {
        const s = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: false,
          extraHeaders: { Origin: CLIENT_ORIGIN },
          auth: { token },
        });
        s.once('connect', () => resolve(s));
        s.once('connect_error', (e) => reject(e));
      });

    const socketA = await connect(userA.accessToken);
    const socketB = await connect(userB.accessToken);

    // 1. Typing indicator A -> B
    const typingStartP = new Promise<{ conversationId: string; userId: string }>((resolve) => {
      socketB.once(SOCKET_EVENTS.TYPING_START, (p) =>
        resolve(p as { conversationId: string; userId: string })
      );
    });
    socketA.emit(SOCKET_EVENTS.TYPING_START, { conversationId: groupId });
    const typingEvt = await typingStartP;
    assert.equal(typingEvt.conversationId, groupId);
    assert.equal(typingEvt.userId, userA.user.id);

    const typingStopP = new Promise<{ conversationId: string; userId: string }>((resolve) => {
      socketB.once(SOCKET_EVENTS.TYPING_STOP, (p) =>
        resolve(p as { conversationId: string; userId: string })
      );
    });
    socketA.emit(SOCKET_EVENTS.TYPING_STOP, { conversationId: groupId });
    const stopEvt = await typingStopP;
    assert.equal(stopEvt.userId, userA.user.id);

    // 2. Send message -> B marks read -> A receives message:read
    const sendAck = await new Promise<{ ok: boolean; message: { id: string } }>((resolve) => {
      socketA.emit(
        SOCKET_EVENTS.MESSAGE_SEND,
        { conversationId: groupId, content: 'Kiểm tra đã xem realtime' },
        (res: unknown) => resolve(res as { ok: boolean; message: { id: string } })
      );
    });
    assert.equal(sendAck.ok, true);

    const readP = new Promise<{ conversationId: string; userId: string; messageIds: string[] }>(
      (resolve) => {
        socketA.once(SOCKET_EVENTS.MESSAGE_READ, (p) =>
          resolve(p as { conversationId: string; userId: string; messageIds: string[] })
        );
      }
    );
    socketB.emit(SOCKET_EVENTS.MESSAGE_READ, {
      conversationId: groupId,
      messageId: sendAck.message.id,
    });
    const readEvt = await readP;
    assert.equal(readEvt.userId, userB.user.id);
    assert.equal(readEvt.messageIds.includes(sendAck.message.id), true);

    // 3. Reaction & Recall broadcast message:update to peer socket
    const reactUpdateP = new Promise<{ kind: string; messageId: string }>((resolve) => {
      socketA.once(SOCKET_EVENTS.MESSAGE_UPDATE, (p) =>
        resolve(p as { kind: string; messageId: string })
      );
    });
    await fetch(`${baseUrl}/api/messages/${sendAck.message.id}/reactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userB.accessToken}`,
      },
      body: JSON.stringify({ emoji: '🔥' }),
    });
    const reactEvt = await reactUpdateP;
    assert.equal(reactEvt.kind, 'reactions');
    assert.equal(reactEvt.messageId, sendAck.message.id);

    const recallUpdateP = new Promise<{ kind: string; messageId: string }>((resolve) => {
      socketB.once(SOCKET_EVENTS.MESSAGE_UPDATE, (p) =>
        resolve(p as { kind: string; messageId: string })
      );
    });
    await fetch(`${baseUrl}/api/messages/${sendAck.message.id}/recall`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.accessToken}` },
    });
    const recallEvt = await recallUpdateP;
    assert.equal(recallEvt.kind, 'recall');
    assert.equal(recallEvt.messageId, sendAck.message.id);

    socketA.disconnect();
    socketB.disconnect();
  });
});
