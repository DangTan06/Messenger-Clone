import { Router } from 'express';
import { z } from 'zod';
import { createRequireAuthMiddleware } from '../middleware/auth.js';
import type { AuthService } from '../services/authService.js';
import type { SearchService } from '../services/searchService.js';

const searchMessagesQuerySchema = z.object({
  q: z
    .string({ error: 'Vui lòng nhập từ khóa tìm kiếm' })
    .trim()
    .min(1, 'Từ khóa tìm kiếm không được để trống')
    .max(100, 'Từ khóa tìm kiếm tối đa 100 ký tự'),
  conversationId: z
    .string()
    .trim()
    .transform((v) => (v === '' ? undefined : v))
    .pipe(z.string().uuid('Mã hội thoại không hợp lệ').optional())
    .optional(),
  limit: z.coerce.number().int().min(1).max(30).optional().default(20),
  offset: z.coerce.number().int().min(0).max(500).optional().default(0),
});

export function createSearchRouter(
  authService: AuthService,
  searchService: SearchService
): Router {
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(authService);

  router.get('/messages', requireAuth, (req, res, next) => {
    try {
      const query = searchMessagesQuerySchema.parse(req.query);
      const data = searchService.searchMessagesForUser(req.authUser!.id, query.q, {
        conversationId: query.conversationId,
        limit: query.limit,
        offset: query.offset,
      });
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
