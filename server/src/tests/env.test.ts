import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { parseEnvConfig } from '../config/env.js';

function makeValidEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: '3001',
    CLIENT_ORIGIN: 'http://localhost:5173',
    DATABASE_PATH: ':memory:',
    UPLOADS_DIR: './server/uploads',
    JWT_ACCESS_SECRET: crypto.randomBytes(32).toString('hex'),
    JWT_REFRESH_SECRET: crypto.randomBytes(32).toString('hex'),
    AI_INTERNAL_TOKEN: crypto.randomBytes(32).toString('hex'),
    MESSAGE_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
    MESSAGE_ENCRYPTION_KEY_ID: 'v1',
  };
}

describe('Startup Environment Secret Validation', () => {
  it('accepts valid randomly generated secrets and 32-byte Base64 encryption key', () => {
    const cfg = parseEnvConfig(makeValidEnv());
    assert.equal(cfg.host, '127.0.0.1');
    assert.equal(cfg.messageEncryptionKey.length, 32);
    assert.equal(cfg.messageEncryptionKeyId, 'v1');
  });

  it('rejects missing required secrets', () => {
    for (const key of [
      'JWT_ACCESS_SECRET',
      'JWT_REFRESH_SECRET',
      'AI_INTERNAL_TOKEN',
      'MESSAGE_ENCRYPTION_KEY',
    ]) {
      const env = makeValidEnv();
      delete env[key];
      assert.throws(() => parseEnvConfig(env), /Thiếu biến môi trường bắt buộc/);
    }
  });

  it('rejects placeholder/sample secrets and short secrets (<32 chars)', () => {
    const shortEnv = makeValidEnv();
    shortEnv.JWT_ACCESS_SECRET = 'short_secret_12345';
    assert.throws(() => parseEnvConfig(shortEnv), /tối thiểu 32 ký tự/);

    const sampleEnv = makeValidEnv();
    sampleEnv.AI_INTERNAL_TOKEN = 'CHANGE_ME_MIN_32_CHARS_AI_INTERNAL_TOKEN_SAMPLE';
    assert.throws(() => parseEnvConfig(sampleEnv), /giá trị mẫu/);
  });

  it('rejects invalid Base64 or non-32-byte MESSAGE_ENCRYPTION_KEY', () => {
    const badBase64 = makeValidEnv();
    badBase64.MESSAGE_ENCRYPTION_KEY = 'not-valid-base64-key-at-all-1234567890123456';
    assert.throws(() => parseEnvConfig(badBase64), /Base64 hợp lệ/);

    const shortKey = makeValidEnv();
    shortKey.MESSAGE_ENCRYPTION_KEY = crypto.randomBytes(16).toString('base64');
    assert.throws(() => parseEnvConfig(shortKey), /đúng 32 bytes/);
  });

  it('rejects wildcard CLIENT_ORIGIN and reused secrets across fields', () => {
    const wildcardOrigin = makeValidEnv();
    wildcardOrigin.CLIENT_ORIGIN = '*';
    assert.throws(() => parseEnvConfig(wildcardOrigin), /CLIENT_ORIGIN/);

    const duplicateSecret = makeValidEnv();
    duplicateSecret.JWT_REFRESH_SECRET = duplicateSecret.JWT_ACCESS_SECRET;
    assert.throws(() => parseEnvConfig(duplicateSecret), /hoàn toàn khác nhau/);
  });
});
