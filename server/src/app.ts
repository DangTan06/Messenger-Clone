import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Server as SocketIOServer } from 'socket.io';
import type Database from 'better-sqlite3';
import type { AppConfig } from './config/env.js';
import { CryptoService } from './crypto/cryptoService.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createGlobalRateLimiter, LoginLockoutStore } from './middleware/security.js';
import { createAttachmentsRouter } from './routes/attachments.js';
import { createAuthRouter } from './routes/auth.js';
import { createConversationsRouter } from './routes/conversations.js';
import { createMessagesRouter } from './routes/messages.js';
import { createSearchRouter } from './routes/search.js';
import { createUsersRouter } from './routes/users.js';
import { AccountService } from './services/accountService.js';
import { AiClientService } from './services/aiClientService.js';
import { AttachmentService } from './services/attachmentService.js';
import { AuthService } from './services/authService.js';
import { ConversationService } from './services/conversationService.js';
import { MessageService } from './services/messageService.js';
import { PresenceService } from './services/presenceService.js';
import { SearchService } from './services/searchService.js';

export interface AppContext {
  app: Express;
  db: Database.Database;
  config: AppConfig;
  cryptoService: CryptoService;
  authService: AuthService;
  presenceService: PresenceService;
  attachmentService: AttachmentService;
  accountService: AccountService;
  messageService: MessageService;
  conversationService: ConversationService;
  searchService: SearchService;
  aiClientService: AiClientService;
  lockoutStore: LoginLockoutStore;
  attachIo: (io: SocketIOServer) => void;
}

export interface CreateAppOptions {
  db: Database.Database;
  config: AppConfig;
  disableRateLimit?: boolean;
}

export function createApp(options: CreateAppOptions): AppContext {
  const { db, config } = options;
  const app = express();
  let ioRef: SocketIOServer | null = null;

  app.disable('x-powered-by');

  // Strict HTTP security headers via helmet
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'blob:', 'data:'],
          fontSrc: ["'self'"],
          connectSrc: ["'self'", config.clientOrigin],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
      frameguard: { action: 'deny' },
      noSniff: true,
      referrerPolicy: { policy: 'no-referrer' },
    })
  );

  // Strict CORS: allow only configured CLIENT_ORIGIN
  app.use(
    cors({
      origin: config.clientOrigin,
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    })
  );

  if (!options.disableRateLimit) {
    app.use(createGlobalRateLimiter(200));
  }

  // Body size limit (100 KB) & cookies
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // Services
  const cryptoService = new CryptoService(config.messageEncryptionKey, config.messageEncryptionKeyId);
  const authService = new AuthService(db, config);
  const presenceService = new PresenceService(db);
  const attachmentService = new AttachmentService(db, cryptoService, config.uploadsDir);
  const accountService = new AccountService(db, attachmentService);
  const messageService = new MessageService(db, cryptoService, presenceService, attachmentService);
  const conversationService = new ConversationService(db, messageService, presenceService);
  const searchService = new SearchService(db, messageService);
  const aiClientService = new AiClientService({ config, messageService });
  const lockoutStore = new LoginLockoutStore(5, 15 * 60 * 1000);

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'messenger-server',
      timestamp: Date.now(),
    });
  });

  // Routes (note: uploads directory is NEVER served statically)
  app.use(
    '/api/auth',
    createAuthRouter({
      authService,
      config,
      lockoutStore,
      disableRateLimit: options.disableRateLimit,
    })
  );
  app.use(
    '/api/users',
    createUsersRouter({
      config,
      authService,
      conversationService,
      attachmentService,
      accountService,
      getIo: () => ioRef,
      disableRateLimit: options.disableRateLimit,
    })
  );
  app.use(
    '/api/conversations',
    createConversationsRouter({
      authService,
      conversationService,
      messageService,
      getIo: () => ioRef,
      disableRateLimit: options.disableRateLimit,
    })
  );
  app.use(
    '/api/messages',
    createMessagesRouter({
      authService,
      messageService,
      getIo: () => ioRef,
    })
  );
  app.use('/api/attachments', createAttachmentsRouter(authService, attachmentService));
  app.use('/api/search', createSearchRouter(authService, searchService));

  // Fallbacks
  app.use(notFoundHandler);
  app.use(errorHandler);

  return {
    app,
    db,
    config,
    cryptoService,
    authService,
    presenceService,
    attachmentService,
    accountService,
    messageService,
    conversationService,
    searchService,
    aiClientService,
    lockoutStore,
    attachIo: (io) => {
      ioRef = io;
    },
  };
}
