import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import type Database from 'better-sqlite3';
import { createApp } from '../app.js';
import { parseEnvConfig } from '../config/env.js';
import { createDatabaseConnection } from '../db/connection.js';
import { AI_ASSISTANT_USER_ID, initializeSchema } from '../db/schema.js';
import { REFRESH_COOKIE_NAME } from '../services/authService.js';

const CLIENT_ORIGIN = 'http://localhost:5173';

function extractCookieValue(setCookieHeaders: string[], name: string): string | null {
  for (const header of setCookieHeaders) {
    const [pair] = header.split(';');
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const key = pair.slice(0, eqIdx).trim();
    const val = pair.slice(eqIdx + 1).trim();
    if (key === name) {
      return val;
    }
  }
  return null;
}

describe('Auth API, Refresh Rotation, Reuse Detection, CSRF & SQLite Integrity', () => {
  let db: Database.Database;
  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    const config = parseEnvConfig({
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
    const { app } = createApp({ db, config, disableRateLimit: true });

    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  it('registers a user, hashes password with bcrypt cost 12, seeds AI Assistant conversation, and sets httpOnly Strict refresh cookie', async () => {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: CLIENT_ORIGIN },
      body: JSON.stringify({
        username: 'nguyen_van_a',
        displayName: 'Nguyễn Văn A',
        password: 'MatKhauAnToan123!',
      }),
    });

    assert.equal(res.status, 201);
    const data = (await res.json()) as {
      accessToken: string;
      user: { id: string; username: string; displayName: string; passwordHash?: string };
    };
    assert.ok(data.accessToken);
    assert.equal(data.user.username, 'nguyen_van_a');
    assert.equal(data.user.passwordHash, undefined);

    const setCookies = res.headers.getSetCookie();
    const rawCookieHeader = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
    assert.ok(rawCookieHeader, 'Refresh cookie must be set');
    assert.match(rawCookieHeader, /HttpOnly/i);
    assert.match(rawCookieHeader, /SameSite=Strict/i);
    assert.match(rawCookieHeader, /Path=\/api\/auth/i);

    // Verify DB stores bcrypt cost-12 hash (never plaintext)
    const userRow = db
      .prepare('SELECT password_hash FROM users WHERE id = ?')
      .get(data.user.id) as { password_hash: string };
    assert.match(userRow.password_hash, /^\$2[aby]\$12\$/);

    // Verify AI Assistant conversation was created automatically with both members
    const aiConv = db
      .prepare(
        `SELECT c.id, c.type, c.name
         FROM conversations c
         JOIN conversation_members cm ON cm.conversation_id = c.id
         WHERE cm.user_id = ? AND c.type = 'ai'`
      )
      .get(data.user.id) as { id: string; type: string; name: string } | undefined;
    assert.ok(aiConv);
    assert.equal(aiConv.name, 'AI Assistant');

    const aiMember = db
      .prepare(
        'SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id = ?'
      )
      .get(aiConv.id, AI_ASSISTANT_USER_ID) as { user_id: string } | undefined;
    assert.ok(aiMember);

    // Verify protected /api/users/me works with Bearer token
    const meRes = await fetch(`${baseUrl}/api/users/me`, {
      headers: { Authorization: `Bearer ${data.accessToken}` },
    });
    assert.equal(meRes.status, 200);
    const meData = (await meRes.json()) as { user: { id: string } };
    assert.equal(meData.user.id, data.user.id);
  });

  it('enforces CSRF Origin check on refresh/logout, rotates refresh token, and revokes all sessions on reuse', async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: CLIENT_ORIGIN },
      body: JSON.stringify({
        username: 'nguyen_van_a',
        password: 'MatKhauAnToan123!',
      }),
    });
    assert.equal(loginRes.status, 200);
    const token1 = extractCookieValue(loginRes.headers.getSetCookie(), REFRESH_COOKIE_NAME);
    assert.ok(token1);

    // Missing Origin on /refresh must be rejected (403 CSRF)
    const badOriginRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: `${REFRESH_COOKIE_NAME}=${token1}` },
    });
    assert.equal(badOriginRes.status, 403);

    // Valid Origin rotates token1 -> token2
    const refreshRes1 = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: CLIENT_ORIGIN,
        Cookie: `${REFRESH_COOKIE_NAME}=${token1}`,
      },
    });
    assert.equal(refreshRes1.status, 200);
    const token2 = extractCookieValue(refreshRes1.headers.getSetCookie(), REFRESH_COOKIE_NAME);
    assert.ok(token2);
    assert.notEqual(token1, token2);

    // Reusing old token1 triggers reuse detection and revokes ALL sessions (including token2!)
    const reuseRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: CLIENT_ORIGIN,
        Cookie: `${REFRESH_COOKIE_NAME}=${token1}`,
      },
    });
    assert.equal(reuseRes.status, 401);

    // Now even token2 must be rejected because all sessions were revoked
    const afterReuseRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: CLIENT_ORIGIN,
        Cookie: `${REFRESH_COOKIE_NAME}=${token2}`,
      },
    });
    assert.equal(afterReuseRes.status, 401);
  });

  it('returns generic login error and locks out after 5 failed attempts per (IP + username)', async () => {
    for (let i = 0; i < 5; i += 1) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: CLIENT_ORIGIN },
        body: JSON.stringify({
          username: 'nguyen_van_a',
          password: 'WrongPassword999',
        }),
      });
      assert.equal(res.status, 401);
      const errData = (await res.json()) as { error: string };
      assert.equal(errData.error, 'Sai tài khoản hoặc mật khẩu');
    }

    // 6th attempt is locked out even with correct password
    const lockedRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: CLIENT_ORIGIN },
      body: JSON.stringify({
        username: 'nguyen_van_a',
        password: 'MatKhauAnToan123!',
      }),
    });
    assert.equal(lockedRes.status, 429);

    // Non-existent user returns the exact same generic message
    const nonExistentRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: CLIENT_ORIGIN },
      body: JSON.stringify({
        username: 'khong_ton_tai_xyz',
        password: 'SomePassword123',
      }),
    });
    assert.equal(nonExistentRes.status, 401);
    const nonExistentData = (await nonExistentRes.json()) as { error: string };
    assert.equal(nonExistentData.error, 'Sai tài khoản hoặc mật khẩu');
  });

  it('blocks login to system user ai-assistant and supports logout-all', async () => {
    const sysRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: CLIENT_ORIGIN },
      body: JSON.stringify({
        username: 'ai-assistant',
        password: 'AnyPassword123',
      }),
    });
    assert.equal(sysRes.status, 401);

    // Register a second user to test logout-all cleanly
    const reg2 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: CLIENT_ORIGIN },
      body: JSON.stringify({
        username: 'tran_thi_b',
        displayName: 'Trần Thị B',
        password: 'MatKhauAnToan456!',
      }),
    });
    assert.equal(reg2.status, 201);
    const reg2Data = (await reg2.json()) as { accessToken: string };
    const cookieA = extractCookieValue(reg2.headers.getSetCookie(), REFRESH_COOKIE_NAME);
    assert.ok(cookieA);

    const logoutAllRes = await fetch(`${baseUrl}/api/auth/logout-all`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${reg2Data.accessToken}` },
    });
    assert.equal(logoutAllRes.status, 200);

    const afterLogoutAll = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: CLIENT_ORIGIN,
        Cookie: `${REFRESH_COOKIE_NAME}=${cookieA}`,
      },
    });
    assert.equal(afterLogoutAll.status, 401);
  });
});
