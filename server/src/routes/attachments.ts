import { Router } from 'express';
import { z } from 'zod';
import { createRequireAuthMiddleware } from '../middleware/auth.js';
import type { AttachmentService } from '../services/attachmentService.js';
import type { AuthService } from '../services/authService.js';

const attachmentIdParamSchema = z.object({
  id: z.string().uuid('Mã tệp đính kèm không hợp lệ'),
});

function buildContentDisposition(isImage: boolean, filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  const encodedUtf8 = encodeURIComponent(filename);
  const dispositionType = isImage ? 'inline' : 'attachment';
  return `${dispositionType}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

export function createAttachmentsRouter(
  authService: AuthService,
  attachmentService: AttachmentService
): Router {
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(authService);

  router.get('/:id', requireAuth, (req, res, next) => {
    try {
      const { id } = attachmentIdParamSchema.parse(req.params);
      const file = attachmentService.getDecryptedAttachmentForUser(id, req.authUser!.id);

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('Content-Length', String(file.buffer.length));
      res.setHeader('Content-Disposition', buildContentDisposition(file.isImage, file.originalName));
      res.status(200).send(file.buffer);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
