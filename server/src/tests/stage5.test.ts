import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type Database from 'better-sqlite3';
import { createApp } from '../app.js';
import { parseEnvConfig } from '../config/env.js';
import { createDatabaseConnection, walCheckpoint } from '../db/connection.js';
import { initializeSchema } from '../db/schema.js';
import { REFRESH_COOKIE_NAME } from '../services/authService.js';

const CLIENT_ORIGIN = 'http://localhost:5173';

function extractCookieValue(setCookieHeaders: string[], name: string): string | null {
  for (const header of setCookieHeaders) {
    const [pair] = header.split(';');
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    if (pair.slice(0, eqIdx).trim() === name) return pair.slice(eqIdx + 1).trim();
  }
  return null;
}

describe('Stage 5: RAM Search & IDOR, Account Deletion, On-Disk Plaintext Audit & Encryption Key Loss/Recovery', () => {
  let tempDir: string;
  let dbPath: string;
  let uploadsDir: string;
  let originalKeyB64: string;
  let jwtAccessSecret: string;
  let jwtRefreshSecret: string;
  let aiInternalToken: string;

  let db: Database.Database;
  let server: http.Server;
  let baseUrl: string;

  let userA: {
    accessToken: string;
    refreshCookie: string;
    user: { id: string; username: string };
  };
  let userB: { accessToken: string; user: { id: string; username: string } };
  let userC: { accessToken: string; user: { id: string; username: string } };
  let directABId: string;
  let groupABId: string;
  let uploadedFilePath: string;

  const SECRET_MESSAGE_MARKER = 'BI_MAT_HOAN_TOAN_KHOA_NHOM_2026_VIETNAM';
  const SECRET_FILE_MARKER = 'NOI_DUNG_TEP_TUYET_MAT_99887766';
  const SECRET_FILENAME = 'ho-so-mat-2026-tuyet-mat.txt';

  function makeEnv(encKeyB64: string): NodeJS.ProcessEnv {
    return {
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '3001',
      CLIENT_ORIGIN,
      DATABASE_PATH: dbPath,
      UPLOADS_DIR: uploadsDir,
      JWT_ACCESS_SECRET: jwtAccessSecret,
      JWT_REFRESH_SECRET: jwtRefreshSecret,
      AI_INTERNAL_TOKEN: aiInternalToken,
      MESSAGE_ENCRYPTION_KEY: encKeyB64,
      MESSAGE_ENCRYPTION_KEY_ID: 'v1',
    };
  }

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'messenger-stage5-audit-'));
    dbPath = path.join(tempDir, 'audit.db');
    uploadsDir = path.join(tempDir, 'uploads');
    originalKeyB64 = crypto.randomBytes(32).toString('base64');
    jwtAccessSecret = crypto.randomBytes(32).toString('hex');
    jwtRefreshSecret = crypto.randomBytes(32).toString('hex');
    aiInternalToken = crypto.randomBytes(32).toString('hex');

    const config = parseEnvConfig(makeEnv(originalKeyB64));
    db = createDatabaseConnection(dbPath);
    initializeSchema(db);
    const ctx = createApp({ db, config, disableRateLimit: true });

    server = http.createServer(ctx.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const reg = async (username: string, displayName: string) => {
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: CLIENT_ORIGIN },
        body: JSON.stringify({ username, displayName, password: 'MatKhauAnToan123!' }),
      });
      assert.equal(res.status, 201);
      const cookie = extractCookieValue(res.headers.getSetCookie(), REFRESH_COOKIE_NAME) ?? '';
      const body = (await res.json()) as {
        accessToken: string;
        user: { id: string; username: string };
      };
      return { ...body, refreshCookie: cookie };
    };

    userA = await reg('s5_user_a', 'An Audit');
    userB = await reg('s5_user_b', 'Bình Audit');
    userC = await reg('s5_user_c', 'Cường Outsider');

    // Create 1-1 chat A <-> B and Group chat A + B
    const dRes = await fetch(`${baseUrl}/api/conversations/direct`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.accessToken}`,
      },
      body: JSON.stringify({ targetUserId: userB.user.id }),
    });
    directABId = ((await dRes.json()) as { conversation: { id: string } }).conversation.id;

    const gRes = await fetch(`${baseUrl}/api/conversations/group`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.accessToken}`,
      },
      body: JSON.stringify({ name: 'Nhóm Kiểm Toán', memberIds: [userB.user.id] }),
    });
    groupABId = ((await gRes.json()) as { conversation: { id: string } }).conversation.id;

    // Upload encrypted message + encrypted text file in directABId
    const form = new FormData();
    form.append('content', `Chào Bình, mã bí mật là ${SECRET_MESSAGE_MARKER} nhé!`);
    form.append('file', new Blob([SECRET_FILE_MARKER], { type: 'text/plain' }), SECRET_FILENAME);
    const msgRes = await fetch(`${baseUrl}/api/conversations/${directABId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.accessToken}` },
      body: form,
    });
    assert.equal(msgRes.status, 201);
    const msgBody = (await msgRes.json()) as { message: { attachments: Array<{ id: string }> } };
    const attId = msgBody.message.attachments[0]!.id;
    const attRow = db
      .prepare('SELECT storage_name FROM attachments WHERE id = ?')
      .get(attId) as { storage_name: string };
    uploadedFilePath = path.join(uploadsDir, attRow.storage_name);
    assert.equal(fs.existsSync(uploadedFilePath), true);
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      db.close();
    } catch {
      // already closed
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('searches decrypted messages in RAM (accented & unaccented) and blocks IDOR from User C', async () => {
    // User B (authorized member) finds message by unaccented Vietnamese keyword
    const okSearch = await fetch(
      `${baseUrl}/api/search/messages?q=${encodeURIComponent('ma bi mat')}`,
      { headers: { Authorization: `Bearer ${userB.accessToken}` } }
    );
    assert.equal(okSearch.status, 200);
    const okData = (await okSearch.json()) as {
      results: Array<{ conversationId: string; content: string }>;
    };
    assert.equal(okData.results.length, 1);
    assert.equal(okData.results[0]?.conversationId, directABId);
    assert.ok(okData.results[0]?.content.includes(SECRET_MESSAGE_MARKER));

    // Outsider User C searching globally for secret marker gets 0 hits
    const outsiderGlobal = await fetch(
      `${baseUrl}/api/search/messages?q=${encodeURIComponent(SECRET_MESSAGE_MARKER)}`,
      { headers: { Authorization: `Bearer ${userC.accessToken}` } }
    );
    assert.equal(outsiderGlobal.status, 200);
    const outsiderData = (await outsiderGlobal.json()) as { results: unknown[] };
    assert.equal(outsiderData.results.length, 0);

    // Outsider User C targeting directABId explicitly gets 403 FORBIDDEN
    const outsiderScoped = await fetch(
      `${baseUrl}/api/search/messages?q=test&conversationId=${directABId}`,
      { headers: { Authorization: `Bearer ${userC.accessToken}` } }
    );
    assert.equal(outsiderScoped.status, 403);
  });

  it('proves zero plaintext exists on disk in SQLite (.db / .db-wal) and uploads directory', () => {
    walCheckpoint(db);

    const dbBytes = fs.readFileSync(dbPath);
    assert.equal(dbBytes.includes(Buffer.from(SECRET_MESSAGE_MARKER, 'utf8')), false);
    assert.equal(dbBytes.includes(Buffer.from(SECRET_FILE_MARKER, 'utf8')), false);
    assert.equal(dbBytes.includes(Buffer.from(SECRET_FILENAME, 'utf8')), false);

    const uploadEntries = fs.readdirSync(uploadsDir);
    assert.ok(uploadEntries.length >= 1);
    for (const entry of uploadEntries) {
      const fileBytes = fs.readFileSync(path.join(uploadsDir, entry));
      assert.equal(fileBytes.includes(Buffer.from(SECRET_FILE_MARKER, 'utf8')), false);
      assert.equal(fileBytes.includes(Buffer.from(SECRET_FILENAME, 'utf8')), false);
    }
  });

  it('fails closed when encryption key is lost/wrong and recovers cleanly when original key is restored', async () => {
    // 1. Open same DB with a WRONG encryption key -> decryption MUST fail (500 DECRYPTION_FAILED)
    const wrongKeyB64 = crypto.randomBytes(32).toString('base64');
    const wrongCfg = parseEnvConfig(makeEnv(wrongKeyB64));
    const wrongDb = createDatabaseConnection(dbPath);
    const wrongApp = createApp({ db: wrongDb, config: wrongCfg, disableRateLimit: true });
    const wrongSrv = http.createServer(wrongApp.app);
    await new Promise<void>((resolve) => wrongSrv.listen(0, '127.0.0.1', () => resolve()));
    const wrongPort = (wrongSrv.address() as AddressInfo).port;

    try {
      const failRes = await fetch(
        `http://127.0.0.1:${wrongPort}/api/conversations/${directABId}/messages`,
        { headers: { Authorization: `Bearer ${userA.accessToken}` } }
      );
      assert.equal(failRes.status, 500);
      const failBody = (await failRes.json()) as { code: string; error: string };
      assert.equal(failBody.code, 'DECRYPTION_FAILED');
      assert.equal(JSON.stringify(failBody).includes(SECRET_MESSAGE_MARKER), false);
    } finally {
      await new Promise<void>((resolve) => wrongSrv.close(() => resolve()));
      wrongDb.close();
    }

    // 2. Restore original key -> exact original message decrypts cleanly again!
    const okRes = await fetch(`${baseUrl}/api/conversations/${directABId}/messages`, {
      headers: { Authorization: `Bearer ${userA.accessToken}` },
    });
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as { messages: Array<{ content: string }> };
    assert.equal(okBody.messages.some((m) => m.content.includes(SECRET_MESSAGE_MARKER)), true);
  });

  it('deletes account + sessions + messages + encrypted files while preserving remaining group members', async () => {
    // Reject wrong confirmation password
    const badDel = await fetch(`${baseUrl}/api/users/me`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.accessToken}`,
      },
      body: JSON.stringify({ password: 'WrongPassword999' }),
    });
    assert.equal(badDel.status, 401);

    // Delete User A with correct password
    const okDel = await fetch(`${baseUrl}/api/users/me`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.accessToken}`,
      },
      body: JSON.stringify({ password: 'MatKhauAnToan123!' }),
    });
    assert.equal(okDel.status, 200);

    // User A's physical encrypted attachment file is deleted from disk
    assert.equal(fs.existsSync(uploadedFilePath), false);

    // User A's JWT & refresh cookie are immediately invalid
    const meAfter = await fetch(`${baseUrl}/api/users/me`, {
      headers: { Authorization: `Bearer ${userA.accessToken}` },
    });
    assert.equal(meAfter.status, 401);

    const refreshAfter = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: CLIENT_ORIGIN,
        Cookie: `${REFRESH_COOKIE_NAME}=${userA.refreshCookie}`,
      },
    });
    assert.equal(refreshAfter.status, 401);

    // Remaining member B still keeps the group and was promoted to admin!
    const grpAfterRes = await fetch(`${baseUrl}/api/conversations/${groupABId}`, {
      headers: { Authorization: `Bearer ${userB.accessToken}` },
    });
    assert.equal(grpAfterRes.status, 200);
    const grpAfter = (await grpAfterRes.json()) as {
      conversation: { members: Array<{ id: string; role: string }> };
    };
    assert.equal(grpAfter.conversation.members.length, 1);
    assert.equal(grpAfter.conversation.members[0]?.id, userB.user.id);
    assert.equal(grpAfter.conversation.members[0]?.role, 'admin');
  });
});
