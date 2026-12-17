import { Router, type Request, type Response } from 'express';
import type { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import { createRequireAuthMiddleware } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  createMemoryUpload,
  createUploadRateLimiter,
  MAX_AVATAR_BYTES,
} from '../middleware/uploadValidation.js';
import type { AccountService } from '../services/accountService.js';
import type { AttachmentService } from '../services/attachmentService.js';
import { REFRESH_COOKIE_NAME, type AuthService } from '../services/authService.js';
import type { ConversationService } from '../services/conversationService.js';
import { conversationRoom, SOCKET_EVENTS, userRoom } from '../socket/index.js';

const updateProfileSchema = z.object({
  displayName: z
    .string({ error: 'Vui lòng nhập tên hiển thị' })
    .trim()
    .min(2, 'Tên hiển thị phải có từ 2 đến 50 ký tự')
    .max(50, 'Tên hiển thị phải có từ 2 đến 50 ký tự')
    .refine(
      (val) => !/[<>]/.test(val) && !/[\x00-\x1F\x7F]/.test(val),
      'Tên hiển thị chứa ký tự không hợp lệ'
    ),
});

const deleteAccountSchema = z.object({
  password: z
    .string({ error: 'Vui lòng nhập mật khẩu để xác nhận xóa tài khoản' })
    .min(1, 'Vui lòng nhập mật khẩu để xác nhận xóa tài khoản')
    .max(128),
});

const searchQuerySchema = z.object({
  q: z.string().max(64).optional().default(''),
  limit: z.coerce.number().int().min(1).max(30).optional().default(20),
});

export interface UsersRouterOptions {
  config: AppConfig;
  authService: AuthService;
  conversationService: ConversationService;
  attachmentService: AttachmentService;
  accountService: AccountService;
  getIo: () => SocketIOServer | null;
  disableRateLimit?: boolean;
}

export function createUsersRouter(options: UsersRouterOptions): Router {
  const { config, authService, conversationService, attachmentService, accountService, getIo } =
    options;
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(authService);
  const avatarUpload = createMemoryUpload(MAX_AVATAR_BYTES);
  const uploadRateLimiter = options.disableRateLimit
    ? (_req: Request, _res: Response, next: () => void) => next()
    : createUploadRateLimiter(30);

  router.get('/me', requireAuth, (req, res) => {
    res.status(200).json({ user: req.authUser });
  });

  router.patch('/me', requireAuth, (req, res, next) => {
    try {
      const body = updateProfileSchema.parse(req.body);
      conversationService.updateDisplayName(req.authUser!.id, body.displayName);
      const updated = authService.getPublicUserById(req.authUser!.id);
      res.status(200).json({ user: updated });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/me/avatar',
    requireAuth,
    uploadRateLimiter,
    avatarUpload.single('avatar'),
    (req, res, next) => {
      try {
        if (!req.file) {
          throw new AppError(400, 'Vui lòng chọn ảnh đại diện để tải lên', 'MISSING_FILE');
        }
        attachmentService.uploadAvatar(req.authUser!.id, req.file);
        const updated = authService.getPublicUserById(req.authUser!.id);
        res.status(200).json({ user: updated });
      } catch (err) {
        if (req.file && Buffer.isBuffer(req.file.buffer)) {
          req.file.buffer.fill(0);
        }
        next(err);
      }
    }
  );

  router.delete('/me', requireAuth, async (req, res, next) => {
    try {
      const body = deleteAccountSchema.parse(req.body ?? {});
      const userId = req.authUser!.id;
      const result = await accountService.deleteAccount(userId, body.password);

      // Disconnect all active sockets of deleted user & notify remaining group members
      const io = getIo();
      if (io) {
        io.in(userRoom(userId)).disconnectSockets(true);
        for (const convId of result.affectedConversationIds) {
          io.to(conversationRoom(convId)).emit(SOCKET_EVENTS.MESSAGE_UPDATE, {
            conversationId: convId,
            kind: 'conversation_updated',
          });
        }
      }

      res.clearCookie(REFRESH_COOKIE_NAME, {
        httpOnly: true,
        sameSite: 'strict',
        secure: config.nodeEnv === 'production',
        path: '/api/auth',
      });

      res.status(200).json({
        message: 'Tài khoản và toàn bộ dữ liệu liên quan của bạn đã được xóa vĩnh viễn.',
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/search', requireAuth, (req, res, next) => {
    try {
      const query = searchQuerySchema.parse(req.query);
      const users = conversationService.searchUsers(req.authUser!.id, query.q, query.limit);
      res.status(200).json({ users });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
