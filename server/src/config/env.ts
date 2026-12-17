import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Workspace root is three levels above server/src/config (or server/dist/config)
export const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..', '..');

export interface AppConfig {
  nodeEnv: 'development' | 'production' | 'test';
  appEnv: 'development' | 'production' | 'test';
  host: string;
  port: number;
  clientOrigin: string;
  databasePath: string;
  uploadsDir: string;
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  aiInternalToken: string;
  messageEncryptionKey: Buffer;
  messageEncryptionKeyId: string;
  aiServiceUrl: string;
  aiConfidenceThreshold: number;
}

const PLACEHOLDER_PATTERNS = [
  /change[_-]?me/i,
  /sample/i,
  /example/i,
  /placeholder/i,
  /your[_-]?secret/i,
  /secret[_-]?here/i,
  /replace[_-]?me/i,
  /default[_-]?secret/i,
  /^test/i,
  /^0+$/,
  /^1+$/,
];

function isPlaceholderOrWeak(value: string): boolean {
  const trimmed = value.trim();
  if (PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return true;
  }
  // Reject strings made of very few unique characters (e.g., "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
  const uniqueChars = new Set(trimmed);
  if (uniqueChars.size < 8) {
    return true;
  }
  return false;
}

function validateStrongSecret(name: string, raw: string | undefined): string {
  if (!raw || raw.trim().length === 0) {
    throw new Error(`Thiếu biến môi trường bắt buộc: ${name}`);
  }
  const value = raw.trim();
  if (value.length < 32) {
    throw new Error(`Biến môi trường ${name} phải có tối thiểu 32 ký tự`);
  }
  if (isPlaceholderOrWeak(value)) {
    throw new Error(
      `Biến môi trường ${name} đang dùng giá trị mẫu hoặc quá yếu. Hãy chạy \`npm run generate-secrets\`.`
    );
  }
  return value;
}

function validateEncryptionKey(raw: string | undefined): Buffer {
  if (!raw || raw.trim().length === 0) {
    throw new Error('Thiếu biến môi trường bắt buộc: MESSAGE_ENCRYPTION_KEY');
  }
  const value = raw.trim();
  if (isPlaceholderOrWeak(value)) {
    throw new Error(
      'MESSAGE_ENCRYPTION_KEY đang dùng giá trị mẫu hoặc không hợp lệ. Hãy chạy `npm run generate-secrets`.'
    );
  }
  // Strict canonical Base64 validation (must be 44 chars ending with '=' for 32 bytes)
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    throw new Error(
      'MESSAGE_ENCRYPTION_KEY phải là chuỗi Base64 hợp lệ giải mã thành đúng 32 bytes.'
    );
  }
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length !== 32 || decoded.toString('base64') !== value) {
    throw new Error(
      'MESSAGE_ENCRYPTION_KEY phải là chuỗi Base64 hợp lệ giải mã thành đúng 32 bytes.'
    );
  }
  // Reject all-zero or low-diversity key bytes
  if (new Set(decoded).size < 8) {
    throw new Error('MESSAGE_ENCRYPTION_KEY không đủ độ ngẫu nhiên.');
  }
  return decoded;
}

function validateOrigin(raw: string | undefined): string {
  const value = (raw ?? 'http://localhost:5173').trim();
  if (value === '*') {
    throw new Error('CLIENT_ORIGIN không được phép là "*"');
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('CLIENT_ORIGIN phải là một URL hợp lệ (ví dụ http://localhost:5173)');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('CLIENT_ORIGIN chỉ hỗ trợ giao thức http hoặc https');
  }
  return parsed.origin;
}

export function loadDotEnvFile(envFilePath = path.join(WORKSPACE_ROOT, '.env')): void {
  if (!fs.existsSync(envFilePath)) {
    return;
  }
  const content = fs.readFileSync(envFilePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function parseEnvConfig(source: NodeJS.ProcessEnv): AppConfig {
  const rawNodeEnv = (source.NODE_ENV ?? 'development').trim();
  const nodeEnv: AppConfig['nodeEnv'] =
    rawNodeEnv === 'production' || rawNodeEnv === 'test' ? rawNodeEnv : 'development';

  const rawAppEnv = (source.APP_ENV ?? nodeEnv).trim();
  const appEnv: AppConfig['appEnv'] =
    rawAppEnv === 'production' || rawAppEnv === 'test' ? rawAppEnv : 'development';

  const host = (source.HOST ?? '127.0.0.1').trim() || '127.0.0.1';
  const portNum = Number.parseInt((source.PORT ?? '3001').trim(), 10);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new Error('PORT phải là số nguyên từ 1 đến 65535');
  }

  const clientOrigin = validateOrigin(source.CLIENT_ORIGIN);
  const jwtAccessSecret = validateStrongSecret('JWT_ACCESS_SECRET', source.JWT_ACCESS_SECRET);
  const jwtRefreshSecret = validateStrongSecret('JWT_REFRESH_SECRET', source.JWT_REFRESH_SECRET);
  const aiInternalToken = validateStrongSecret('AI_INTERNAL_TOKEN', source.AI_INTERNAL_TOKEN);
  const messageEncryptionKey = validateEncryptionKey(source.MESSAGE_ENCRYPTION_KEY);

  const distinctSecrets = new Set([
    jwtAccessSecret,
    jwtRefreshSecret,
    aiInternalToken,
    (source.MESSAGE_ENCRYPTION_KEY ?? '').trim(),
  ]);
  if (distinctSecrets.size !== 4) {
    throw new Error(
      'JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, AI_INTERNAL_TOKEN và MESSAGE_ENCRYPTION_KEY phải hoàn toàn khác nhau.'
    );
  }

  const messageEncryptionKeyId = (source.MESSAGE_ENCRYPTION_KEY_ID ?? 'v1').trim();
  if (!messageEncryptionKeyId || messageEncryptionKeyId.length > 32) {
    throw new Error('MESSAGE_ENCRYPTION_KEY_ID không hợp lệ');
  }

  const rawDbPath = (source.DATABASE_PATH ?? './server/data/messenger.db').trim();
  const databasePath =
    rawDbPath === ':memory:'
      ? ':memory:'
      : path.isAbsolute(rawDbPath)
        ? rawDbPath
        : path.resolve(WORKSPACE_ROOT, rawDbPath);

  const rawUploadsDir = (source.UPLOADS_DIR ?? './server/uploads').trim();
  const uploadsDir = path.isAbsolute(rawUploadsDir)
    ? rawUploadsDir
    : path.resolve(WORKSPACE_ROOT, rawUploadsDir);

  const aiServiceUrl = (source.AI_SERVICE_URL ?? 'http://127.0.0.1:8000').trim();
  const thresholdNum = Number.parseFloat((source.AI_CONFIDENCE_THRESHOLD ?? '0.55').trim());
  const aiConfidenceThreshold =
    Number.isFinite(thresholdNum) && thresholdNum >= 0 && thresholdNum <= 1 ? thresholdNum : 0.55;

  return {
    nodeEnv,
    appEnv,
    host,
    port: portNum,
    clientOrigin,
    databasePath,
    uploadsDir,
    jwtAccessSecret,
    jwtRefreshSecret,
    aiInternalToken,
    messageEncryptionKey,
    messageEncryptionKeyId,
    aiServiceUrl,
    aiConfidenceThreshold,
  };
}

export function loadConfig(): AppConfig {
  loadDotEnvFile();
  return parseEnvConfig(process.env);
}
