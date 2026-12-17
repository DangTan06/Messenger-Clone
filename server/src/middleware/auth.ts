import type { NextFunction, Request, Response } from 'express';
import type { AuthService, PublicUser } from '../services/authService.js';
import { AppError } from './errorHandler.js';

declare global {
  namespace Express {
    interface Request {
      authUser?: PublicUser;
    }
  }
}

export function createRequireAuthMiddleware(authService: AuthService) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      next(new AppError(401, 'Bạn cần đăng nhập để thực hiện thao tác này', 'UNAUTHORIZED'));
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      next(new AppError(401, 'Token xác thực không hợp lệ', 'UNAUTHORIZED'));
      return;
    }

    try {
      const payload = authService.verifyAccessToken(token);
      const user = authService.getPublicUserById(payload.sub);
      if (!user) {
        next(new AppError(401, 'Tài khoản không còn hợp lệ', 'UNAUTHORIZED'));
        return;
      }
      req.authUser = user;
      next();
    } catch (err) {
      next(err);
    }
  };
}
