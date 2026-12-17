import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const isWindows = process.platform === 'win32';
const serverDir = path.join(rootDir, 'server');
const clientDir = path.join(rootDir, 'client');
const aiDir = path.join(rootDir, 'ai-service');

const children = [];

function startProcess(label, command, args, cwd) {
  const child = spawn(command, args, {
    cwd,
    stdio: 'inherit',
    shell: false,
  });
  child.on('error', (err) => {
    console.error(`[${label}] không thể khởi chạy: ${err.message}`);
  });
  child.on('exit', (code) => {
    console.log(`[${label}] đã dừng với mã thoát ${code ?? 0}`);
  });
  children.push(child);
  return child;
}

console.log('Đang biên dịch TypeScript cho server...');
const tscBin = path.join(serverDir, 'node_modules', 'typescript', 'bin', 'tsc');
const buildResult = spawnSync(process.execPath, [tscBin], {
  cwd: serverDir,
  stdio: 'inherit',
  shell: false,
});
if (buildResult.status !== 0) {
  console.error('[server] Biên dịch TypeScript thất bại.');
  process.exit(buildResult.status ?? 1);
}

console.log('Khởi động đồng thời cả 3 dịch vụ (server:3001, client:5173, ai-service:8000)...');

// 1. Backend Server (port 3001)
startProcess('server', process.execPath, ['dist/index.js'], serverDir);

// 2. Frontend Vite Dev Server (port 5173)
const viteBin = path.join(clientDir, 'node_modules', 'vite', 'bin', 'vite.js');
startProcess('client', process.execPath, [viteBin, '--host', 'localhost', '--port', '5173'], clientDir);

// 3. Local AI Service (port 8000, localhost only)
const aiMainPath = path.join(aiDir, 'app', 'main.py');
const venvPython = isWindows
  ? path.join(aiDir, '.venv', 'Scripts', 'python.exe')
  : path.join(aiDir, '.venv', 'bin', 'python');

if (fs.existsSync(aiMainPath) && fs.existsSync(venvPython)) {
  startProcess(
    'ai-service',
    venvPython,
    ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8000'],
    aiDir
  );
} else {
  console.log('[ai-service] Chưa tìm thấy .venv hoặc app/main.py — bỏ qua khởi chạy AI Service.');
}

function shutdown() {
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
