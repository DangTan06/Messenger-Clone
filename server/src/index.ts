import http from 'node:http';
import { createApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createDatabaseConnection, ensureUploadsDirectory } from './db/connection.js';
import { initializeSchema } from './db/schema.js';
import { createSocketServer } from './socket/index.js';

function bootstrap(): void {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cấu hình môi trường không hợp lệ';
    console.error(`[STARTUP ERROR] ${message}`);
    process.exit(1);
  }

  ensureUploadsDirectory(config.uploadsDir);
  const db = createDatabaseConnection(config.databasePath);
  initializeSchema(db);

  const ctx = createApp({ db, config });
  const server = http.createServer(ctx.app);
  const io = createSocketServer({
    httpServer: server,
    config,
    authService: ctx.authService,
    conversationService: ctx.conversationService,
    messageService: ctx.messageService,
    presenceService: ctx.presenceService,
    aiClientService: ctx.aiClientService,
  });
  ctx.attachIo(io);

  server.listen(config.port, config.host, () => {
    console.log(
      `[server] Đang chạy tại http://${config.host}:${config.port} (NODE_ENV=${config.nodeEnv}, CORS=${config.clientOrigin})`
    );
  });

  const shutdown = () => {
    console.log('[server] Đang dừng máy chủ...');
    io.close(() => {
      server.close(() => {
        db.close();
        process.exit(0);
      });
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap();
