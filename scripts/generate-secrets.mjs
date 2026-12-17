import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const envExamplePath = path.join(rootDir, '.env.example');
const envPath = path.join(rootDir, '.env');

const forceOverwrite = process.argv.includes('--force');

function generateRandomHexSecret(byteLength = 32) {
  return crypto.randomBytes(byteLength).toString('hex'); // 64 hex chars (>= 32 chars)
}

function generateAes256KeyBase64() {
  return crypto.randomBytes(32).toString('base64'); // 44 Base64 chars -> exactly 32 bytes
}

if (!fs.existsSync(envExamplePath)) {
  console.error('Không tìm thấy file .env.example ở thư mục gốc.');
  process.exit(1);
}

if (fs.existsSync(envPath) && !forceOverwrite) {
  console.log('File .env đã tồn tại. Dùng `node scripts/generate-secrets.mjs --force` nếu muốn tạo lại toàn bộ secret.');
  process.exit(0);
}

const replacements = new Map([
  ['JWT_ACCESS_SECRET', generateRandomHexSecret(32)],
  ['JWT_REFRESH_SECRET', generateRandomHexSecret(32)],
  ['AI_INTERNAL_TOKEN', generateRandomHexSecret(32)],
  ['MESSAGE_ENCRYPTION_KEY', generateAes256KeyBase64()],
]);

const templateLines = fs.readFileSync(envExamplePath, 'utf8').split(/\r?\n/);
const outputLines = templateLines.map((line) => {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) {
    return line;
  }
  const eqIndex = line.indexOf('=');
  if (eqIndex === -1) {
    return line;
  }
  const key = line.slice(0, eqIndex).trim();
  if (replacements.has(key)) {
    return `${key}=${replacements.get(key)}`;
  }
  return line;
});

// Write .env with restrictive permissions on POSIX (0o600); never log secret values.
fs.writeFileSync(envPath, outputLines.join('\n'), { encoding: 'utf8', mode: 0o600 });
console.log('Đã sinh các secret ngẫu nhiên bằng crypto.randomBytes và ghi vào file .env.');
console.log('Lưu ý: Không in giá trị secret ra màn hình và tuyệt đối không commit file .env.');
