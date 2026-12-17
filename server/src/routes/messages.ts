import { Router } from 'express';
import type { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import { createRequireAuthMiddleware } from '../middleware/auth.js';
import type { AuthService } from '../services/authService.js';
import type { MessageService } from '../services/messageService.js';
import { conversationRoom, SOCKET_EVENTS } from '../socket/index.js';

const messageIdParamSchema = z.object({
  id: z.string().uuid('Mã tin nhắn không hợp lệ'),
});

export const ALLOWED_REACTION_EMOJIS = new Set(['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥', '🎉']);

const reactionBodySchema = z.object({
  emoji: z
    .string({ error: 'Vui lòng chọn biểu tượng cảm xúc' })
    .trim()
    .refine((val) => ALLOWED_REACTION_EMOJIS.has(val), 'Biểu tượng cảm xúc không được hỗ trợ'),
});

export interface MessagesRouterOptions {
  authService: AuthService;
  messageService: MessageService;
  getIo: () => SocketIOServer | null;
}

export function createMessagesRouter(options: MessagesRouterOptions): Router {
  const { authService, messageService, getIo } = options;
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(authService);

  router.use(requireAuth);

  router.post('/:id/reactions', (req, res, next) => {
    try {
      const { id } = messageIdParamSchema.parse(req.params);
      const body = reactionBodySchema.parse(req.body);
      const result = messageService.toggleReaction(id, req.authUser!.id, body.emoji);

      const io = getIo();
      if (io) {
        io.to(conversationRoom(result.conversationId)).emit(SOCKET_EVENTS.MESSAGE_UPDATE, {
          conversationId: result.conversationId,
          kind: 'reactions',
          messageId: result.messageId,
          reactions: result.reactions,
        });
      }

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/recall', (req, res, next) => {
    try {
      const { id } = messageIdParamSchema.parse(req.params);
      const result = messageService.recallMessage(id, req.authUser!.id);

      const io = getIo();
      if (io) {
        io.to(conversationRoom(result.conversationId)).emit(SOCKET_EVENTS.MESSAGE_UPDATE, {
          conversationId: result.conversationId,
          kind: 'recall',
          messageId: result.messageId,
          recalledAt: result.recalledAt,
        });
      }

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
