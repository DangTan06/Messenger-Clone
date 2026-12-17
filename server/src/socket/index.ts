import type http from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import { extractGroupAiQuery, type AiClientService } from '../services/aiClientService.js';
import type { AuthService, PublicUser } from '../services/authService.js';
import type { ConversationService } from '../services/conversationService.js';
import type { MessageService } from '../services/messageService.js';
import type { PresenceService } from '../services/presenceService.js';

export const SOCKET_EVENTS = {
  MESSAGE_SEND: 'message:send',
  MESSAGE_NEW: 'message:new',
  MESSAGE_READ: 'message:read',
  MESSAGE_UPDATE: 'message:update',
  TYPING_START: 'typing:start',
  TYPING_STOP: 'typing:stop',
  PRESENCE_UPDATE: 'presence:update',
  AI_CHUNK: 'ai:chunk',
  AI_DONE: 'ai:done',
  AI_ERROR: 'ai:error',
} as const;

const messageSendSchema = z.object({
  conversationId: z.string().uuid('Mã hội thoại không hợp lệ'),
  content: z
    .string()
    .trim()
    .min(1, 'Nội dung tin nhắn không được để trống')
    .max(2000, 'Tin nhắn tối đa 2000 ký tự'),
  clientMessageId: z.string().trim().min(1).max(64).optional(),
  replyToMessageId: z.string().uuid().optional().nullable(),
});

const messageReadSchema = z.object({
  conversationId: z.string().uuid('Mã hội thoại không hợp lệ'),
  messageId: z.string().uuid('Mã tin nhắn không hợp lệ').optional(),
});

const typingSchema = z.object({
  conversationId: z.string().uuid('Mã hội thoại không hợp lệ'),
});

interface SocketData {
  user: PublicUser;
  tokenExpMs: number;
}

class SlidingWindowRateLimiter {
  private readonly timestamps: number[] = [];
  private readonly maxEvents: number;
  private readonly windowMs: number;

  constructor(maxEvents: number, windowMs: number) {
    this.maxEvents = maxEvents;
    this.windowMs = windowMs;
  }

  public allow(now = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    while (this.timestamps.length > 0 && (this.timestamps[0] ?? 0) <= cutoff) {
      this.timestamps.shift();
    }
    if (this.timestamps.length >= this.maxEvents) {
      return false;
    }
    this.timestamps.push(now);
    return true;
  }
}

export function userRoom(userId: string): string {
  return `user:${userId}`;
}

export function conversationRoom(conversationId: string): string {
  return `conv:${conversationId}`;
}

export interface SocketServerDeps {
  httpServer: http.Server;
  config: AppConfig;
  authService: AuthService;
  conversationService: ConversationService;
  messageService: MessageService;
  presenceService: PresenceService;
  aiClientService?: AiClientService;
}

export function createSocketServer(deps: SocketServerDeps): SocketIOServer {
  const {
    httpServer,
    config,
    authService,
    conversationService,
    messageService,
    presenceService,
    aiClientService,
  } = deps;

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: config.clientOrigin,
      credentials: true,
      methods: ['GET', 'POST'],
    },
    maxHttpBufferSize: 32 * 1024, // 32 KB strict limit
    pingTimeout: 20000,
    pingInterval: 25000,
  });

  // Handshake JWT authentication & per-user connection cap
  io.use((socket, next) => {
    const authToken =
      typeof socket.handshake.auth?.token === 'string'
        ? socket.handshake.auth.token.trim()
        : undefined;
    const headerAuth =
      typeof socket.handshake.headers.authorization === 'string' &&
      socket.handshake.headers.authorization.startsWith('Bearer ')
        ? socket.handshake.headers.authorization.slice('Bearer '.length).trim()
        : undefined;

    const rawToken = authToken || headerAuth;
    if (!rawToken) {
      next(new Error('UNAUTHORIZED'));
      return;
    }

    try {
      const payload = authService.verifyAccessToken(rawToken);
      const user = authService.getPublicUserById(payload.sub);
      if (!user) {
        next(new Error('UNAUTHORIZED'));
        return;
      }

      const tokenExpMs = (payload.exp ?? 0) * 1000;
      if (tokenExpMs <= Date.now()) {
        next(new Error('TOKEN_EXPIRED'));
        return;
      }

      const data = socket.data as SocketData;
      data.user = user;
      data.tokenExpMs = tokenExpMs;
      next();
    } catch {
      next(new Error('UNAUTHORIZED'));
    }
  });

  function isTokenExpired(socket: Socket): boolean {
    const data = socket.data as SocketData;
    return Date.now() >= data.tokenExpMs;
  }

  io.on('connection', (socket) => {
    const data = socket.data as SocketData;
    const currentUser = data.user;

    // Enforce max concurrent connections per user
    const conn = presenceService.addConnection(currentUser.id, socket.id);
    if (!conn.allowed) {
      socket.disconnect(true);
      return;
    }

    // Automatically disconnect socket when access token expires
    const msUntilExpiry = Math.max(0, data.tokenExpMs - Date.now());
    const expiryTimer = setTimeout(() => {
      socket.disconnect(true);
    }, Math.min(msUntilExpiry, 2_147_483_647));

    // Join personal room and all authorized conversation rooms from DB (never trust client input)
    void socket.join(userRoom(currentUser.id));
    const convIds = conversationService.getUserConversationIds(currentUser.id);
    for (const cid of convIds) {
      void socket.join(conversationRoom(cid));
    }

    // Mark undelivered messages for this user as delivered and notify senders
    const deliveredBatches = messageService.markPendingMessagesDelivered(currentUser.id);
    for (const batch of deliveredBatches) {
      io.to(conversationRoom(batch.conversationId)).emit(SOCKET_EVENTS.MESSAGE_UPDATE, {
        conversationId: batch.conversationId,
        kind: 'delivered',
        messageIds: batch.messageIds,
        userId: currentUser.id,
      });
    }

    // Broadcast online status to related peers if this was the first active socket
    if (conn.becameOnline) {
      const peers = conversationService.getRelatedPeerUserIds(currentUser.id);
      for (const peerId of peers) {
        io.to(userRoom(peerId)).emit(SOCKET_EVENTS.PRESENCE_UPDATE, {
          userId: currentUser.id,
          isOnline: true,
          lastSeenAt: null,
        });
      }
    }

    // Per-socket rate limiters
    const messageLimiter = new SlidingWindowRateLimiter(20, 10_000);
    const typingLimiter = new SlidingWindowRateLimiter(15, 10_000);

    socket.on(
      SOCKET_EVENTS.MESSAGE_SEND,
      async (rawPayload: unknown, ack?: (response: Record<string, unknown>) => void) => {
        const reply = (payload: Record<string, unknown>) => {
          if (typeof ack === 'function') {
            ack(payload);
          }
        };

        if (isTokenExpired(socket)) {
          reply({ ok: false, code: 'TOKEN_EXPIRED', error: 'Phiên đăng nhập đã hết hạn' });
          socket.disconnect(true);
          return;
        }

        if (!messageLimiter.allow()) {
          reply({
            ok: false,
            code: 'RATE_LIMITED',
            error: 'Bạn đang gửi tin nhắn quá nhanh. Vui lòng chậm lại.',
          });
          return;
        }

        const parsed = messageSendSchema.safeParse(rawPayload);
        if (!parsed.success) {
          reply({
            ok: false,
            code: 'VALIDATION_ERROR',
            error: parsed.error.issues[0]?.message ?? 'Dữ liệu tin nhắn không hợp lệ',
          });
          return;
        }

        const { conversationId, content, clientMessageId, replyToMessageId } = parsed.data;

        // Always verify membership in DB before saving or broadcasting
        if (!messageService.isConversationMember(conversationId, currentUser.id)) {
          reply({
            ok: false,
            code: 'FORBIDDEN',
            error: 'Bạn không phải thành viên của hội thoại này',
          });
          return;
        }

        try {
          const { message, deduplicated } = messageService.sendTextMessage({
            conversationId,
            senderId: currentUser.id,
            content,
            clientMessageId: clientMessageId ?? null,
            replyToMessageId: replyToMessageId ?? null,
          });

          // Ensure all online members are joined to this conversation room
          const memberIds = conversationService.getConversationMemberIds(conversationId);
          for (const memberId of memberIds) {
            io.in(userRoom(memberId)).socketsJoin(conversationRoom(conversationId));
          }

          if (!deduplicated) {
            io.to(conversationRoom(conversationId)).emit(SOCKET_EVENTS.MESSAGE_NEW, {
              message,
            });
          }

          reply({ ok: true, message, deduplicated });

          // Trigger local AI asynchronously (never blocks normal chat flow)
          if (!deduplicated && aiClientService) {
            const convType = messageService.getConversationType(conversationId);
            let aiPrompt: string | null = null;
            if (convType === 'ai') {
              aiPrompt = content;
            } else if (convType === 'group') {
              aiPrompt = extractGroupAiQuery(content);
            }

            if (aiPrompt) {
              void aiClientService.handleConversationPrompt({
                io,
                room: conversationRoom(conversationId),
                conversationId,
                requesterUserId: currentUser.id,
                promptText: aiPrompt,
                triggerMessageId: message.id,
              });
            }
          }
        } catch (err) {
          const msg =
            err instanceof Error && 'statusCode' in err
              ? err.message
              : 'Không thể gửi tin nhắn lúc này';
          reply({ ok: false, code: 'SEND_FAILED', error: msg });
        }
      }
    );

    socket.on(
      SOCKET_EVENTS.MESSAGE_READ,
      (rawPayload: unknown, ack?: (response: Record<string, unknown>) => void) => {
        const reply = (payload: Record<string, unknown>) => {
          if (typeof ack === 'function') {
            ack(payload);
          }
        };

        if (isTokenExpired(socket)) {
          reply({ ok: false, code: 'TOKEN_EXPIRED', error: 'Phiên đăng nhập đã hết hạn' });
          socket.disconnect(true);
          return;
        }

        const parsed = messageReadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          reply({ ok: false, code: 'VALIDATION_ERROR', error: 'Dữ liệu không hợp lệ' });
          return;
        }

        const { conversationId, messageId } = parsed.data;
        if (!messageService.isConversationMember(conversationId, currentUser.id)) {
          reply({ ok: false, code: 'FORBIDDEN', error: 'Bạn không có quyền truy cập hội thoại này' });
          return;
        }

        try {
          const result = messageService.markConversationRead(
            conversationId,
            currentUser.id,
            messageId
          );

          if (result.messageIds.length > 0) {
            io.to(conversationRoom(conversationId)).emit(SOCKET_EVENTS.MESSAGE_READ, {
              conversationId,
              userId: currentUser.id,
              messageIds: result.messageIds,
              lastReadMessageId: result.lastReadMessageId,
              readAt: result.readAt,
            });
          }

          reply({ ok: true, ...result });
        } catch {
          reply({ ok: false, code: 'READ_FAILED', error: 'Không thể cập nhật trạng thái đã đọc' });
        }
      }
    );

    socket.on(SOCKET_EVENTS.TYPING_START, (rawPayload: unknown) => {
      if (isTokenExpired(socket)) {
        socket.disconnect(true);
        return;
      }
      if (!typingLimiter.allow()) return;

      const parsed = typingSchema.safeParse(rawPayload);
      if (!parsed.success) return;

      const { conversationId } = parsed.data;
      if (!messageService.isConversationMember(conversationId, currentUser.id)) return;

      socket.to(conversationRoom(conversationId)).emit(SOCKET_EVENTS.TYPING_START, {
        conversationId,
        userId: currentUser.id,
        displayName: currentUser.displayName,
      });
    });

    socket.on(SOCKET_EVENTS.TYPING_STOP, (rawPayload: unknown) => {
      if (isTokenExpired(socket)) {
        socket.disconnect(true);
        return;
      }
      if (!typingLimiter.allow()) return;

      const parsed = typingSchema.safeParse(rawPayload);
      if (!parsed.success) return;

      const { conversationId } = parsed.data;
      if (!messageService.isConversationMember(conversationId, currentUser.id)) return;

      socket.to(conversationRoom(conversationId)).emit(SOCKET_EVENTS.TYPING_STOP, {
        conversationId,
        userId: currentUser.id,
      });
    });

    socket.on('disconnect', () => {
      clearTimeout(expiryTimer);
      const removed = presenceService.removeConnection(currentUser.id, socket.id);
      if (removed.becameOffline) {
        const peers = conversationService.getRelatedPeerUserIds(currentUser.id);
        for (const peerId of peers) {
          io.to(userRoom(peerId)).emit(SOCKET_EVENTS.PRESENCE_UPDATE, {
            userId: currentUser.id,
            isOnline: false,
            lastSeenAt: removed.lastSeenAt,
          });
        }
      }
    });
  });

  return io;
}
