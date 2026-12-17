import { Router, type Request, type Response } from 'express';
import type { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import { createRequireAuthMiddleware } from '../middleware/auth.js';
import {
  createMemoryUpload,
  createUploadRateLimiter,
  MAX_ATTACHMENT_BYTES,
} from '../middleware/uploadValidation.js';
import type { AuthService } from '../services/authService.js';
import type { ConversationService } from '../services/conversationService.js';
import type { MessageService } from '../services/messageService.js';
import { conversationRoom, SOCKET_EVENTS, userRoom } from '../socket/index.js';

const conversationIdParamSchema = z.object({
  id: z.string().uuid('Mã hội thoại không hợp lệ'),
});

const memberRemoveParamSchema = z.object({
  id: z.string().uuid('Mã hội thoại không hợp lệ'),
  userId: z.string().uuid('Mã người dùng không hợp lệ'),
});

const createDirectSchema = z.object({
  targetUserId: z.string().uuid('Mã người dùng không hợp lệ'),
});

const groupNameSchema = z
  .string({ error: 'Vui lòng nhập tên nhóm' })
  .trim()
  .min(2, 'Tên nhóm phải có từ 2 đến 60 ký tự')
  .max(60, 'Tên nhóm phải có từ 2 đến 60 ký tự')
  .refine(
    (val) => !/[<>]/.test(val) && !/[\x00-\x1F\x7F]/.test(val),
    'Tên nhóm chứa ký tự không hợp lệ'
  );

const createGroupSchema = z.object({
  name: groupNameSchema,
  memberIds: z
    .array(z.string().uuid('Mã thành viên không hợp lệ'))
    .min(1, 'Cần chọn ít nhất 1 thành viên để tạo nhóm')
    .max(49, 'Nhóm tối đa 50 thành viên'),
});

const renameGroupSchema = z.object({
  name: groupNameSchema,
});

const addMembersSchema = z.object({
  userIds: z
    .array(z.string().uuid('Mã người dùng không hợp lệ'))
    .min(1, 'Vui lòng chọn ít nhất một người dùng')
    .max(49),
});

const listMessagesQuerySchema = z.object({
  before: z.coerce.number().int().positive().optional(),
  beforeId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional().default(30),
});

const postMessageFieldsSchema = z.object({
  content: z.string().max(2000, 'Nội dung tin nhắn tối đa 2000 ký tự').optional().default(''),
  clientMessageId: z.string().trim().min(1).max(64).optional(),
  replyToMessageId: z
    .string()
    .trim()
    .transform((v) => (v === '' ? undefined : v))
    .pipe(z.string().uuid().optional())
    .optional(),
});

export interface ConversationsRouterOptions {
  authService: AuthService;
  conversationService: ConversationService;
  messageService: MessageService;
  getIo: () => SocketIOServer | null;
  disableRateLimit?: boolean;
}

export function createConversationsRouter(options: ConversationsRouterOptions): Router {
  const { authService, conversationService, messageService, getIo } = options;
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(authService);
  const fileUpload = createMemoryUpload(MAX_ATTACHMENT_BYTES);
  const uploadRateLimiter = options.disableRateLimit
    ? (_req: Request, _res: Response, next: () => void) => next()
    : createUploadRateLimiter(40);

  router.use(requireAuth);

  router.get('/', (req, res, next) => {
    try {
      const conversations = conversationService.listUserConversations(req.authUser!.id);
      res.status(200).json({ conversations });
    } catch (err) {
      next(err);
    }
  });

  router.post('/direct', (req, res, next) => {
    try {
      const body = createDirectSchema.parse(req.body);
      const result = conversationService.createOrGetDirectConversation(
        req.authUser!.id,
        body.targetUserId
      );

      const io = getIo();
      if (io) {
        const room = conversationRoom(result.conversation.id);
        io.in(userRoom(req.authUser!.id)).socketsJoin(room);
        io.in(userRoom(body.targetUserId)).socketsJoin(room);
      }

      res.status(result.created ? 201 : 200).json({
        conversation: result.conversation,
        created: result.created,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/group', (req, res, next) => {
    try {
      const body = createGroupSchema.parse(req.body);
      const conversation = conversationService.createGroupConversation(
        req.authUser!.id,
        body.name,
        body.memberIds
      );

      const io = getIo();
      if (io) {
        const room = conversationRoom(conversation.id);
        for (const m of conversation.members) {
          io.in(userRoom(m.id)).socketsJoin(room);
        }
        io.to(room).emit(SOCKET_EVENTS.MESSAGE_UPDATE, {
          conversationId: conversation.id,
          kind: 'conversation_updated',
        });
      }

      res.status(201).json({ conversation });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', (req, res, next) => {
    try {
      const { id } = conversationIdParamSchema.parse(req.params);
      const conversation = conversationService.getConversationForUser(id, req.authUser!.id);
      res.status(200).json({ conversation });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', (req, res, next) => {
    try {
      const { id } = conversationIdParamSchema.parse(req.params);
      const body = renameGroupSchema.parse(req.body);
      const conversation = conversationService.renameGroupConversation(
        id,
        req.authUser!.id,
        body.name
      );

      const io = getIo();
      if (io) {
        io.to(conversationRoom(id)).emit(SOCKET_EVENTS.MESSAGE_UPDATE, {
          conversationId: id,
          kind: 'conversation_updated',
        });
      }

      res.status(200).json({ conversation });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/members', (req, res, next) => {
    try {
      const { id } = conversationIdParamSchema.parse(req.params);
      const body = addMembersSchema.parse(req.body);
      const result = conversationService.addGroupMembers(id, req.authUser!.id, body.userIds);

      const io = getIo();
      if (io) {
        const room = conversationRoom(id);
        for (const uid of result.addedUserIds) {
          io.in(userRoom(uid)).socketsJoin(room);
        }
        io.to(room).emit(SOCKET_EVENTS.MESSAGE_UPDATE, {
          conversationId: id,
          kind: 'conversation_updated',
        });
      }

      res.status(200).json({ conversation: result.conversation });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id/members/:userId', (req, res, next) => {
    try {
      const { id, userId } = memberRemoveParamSchema.parse(req.params);
      const result = conversationService.removeGroupMember(id, req.authUser!.id, userId);

      const io = getIo();
      if (io) {
        const room = conversationRoom(id);
        io.in(userRoom(userId)).socketsLeave(room);
        io.to(userRoom(userId)).emit(SOCKET_EVENTS.MESSAGE_UPDATE, {
          conversationId: id,
          kind: 'conversation_removed',
        });
        if (!result.conversationDeleted) {
          io.to(room).emit(SOCKET_EVENTS.MESSAGE_UPDATE, {
            conversationId: id,
            kind: 'conversation_updated',
          });
        }
      }

      res.status(200).json({
        message:
          userId === req.authUser!.id
            ? 'Bạn đã rời khỏi nhóm'
            : 'Đã xóa thành viên khỏi nhóm',
        conversationDeleted: result.conversationDeleted,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/messages', (req, res, next) => {
    try {
      const { id } = conversationIdParamSchema.parse(req.params);
      const query = listMessagesQuerySchema.parse(req.query);
      const page = messageService.getMessagesForUser(id, req.authUser!.id, {
        before: query.before,
        beforeId: query.beforeId,
        limit: query.limit,
      });
      res.status(200).json(page);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:id/messages',
    uploadRateLimiter,
    fileUpload.single('file'),
    (req, res, next) => {
      try {
        const { id } = conversationIdParamSchema.parse(req.params);
        const fields = postMessageFieldsSchema.parse(req.body ?? {});

        const { message, deduplicated } = messageService.sendMessageWithAttachment({
          conversationId: id,
          senderId: req.authUser!.id,
          content: fields.content,
          file: req.file,
          clientMessageId: fields.clientMessageId ?? null,
          replyToMessageId: fields.replyToMessageId ?? null,
        });

        const io = getIo();
        if (io && !deduplicated) {
          const memberIds = conversationService.getConversationMemberIds(id);
          const room = conversationRoom(id);
          for (const memberId of memberIds) {
            io.in(userRoom(memberId)).socketsJoin(room);
          }
          io.to(room).emit(SOCKET_EVENTS.MESSAGE_NEW, { message });
        }

        res.status(deduplicated ? 200 : 201).json({ message, deduplicated });
      } catch (err) {
        if (req.file && Buffer.isBuffer(req.file.buffer)) {
          req.file.buffer.fill(0);
        }
        next(err);
      }
    }
  );

  return router;
}
