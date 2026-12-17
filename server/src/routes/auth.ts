import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import { AppError } from '../middleware/errorHandler.js';
import { createRequireAuthMiddleware } from '../middleware/auth.js';
import {
  createAuthRateLimiter,
  createCsrfOriginMiddleware,
  LoginLockoutStore,
} from '../middleware/security.js';
import {
  REFRESH_COOKIE_NAME,
  REFRESH_TOKEN_TTL_MS,
  type AuthService,
} from '../services/authService.js';

const usernameSchema = z
  .string({ error: 'Vui lòng nhập tên đăng nhập' })
  .trim()
  .min(3, 'Tên đăng nhập phải có từ 3 đến 32 ký tự')
  .max(32, 'Tên đăng nhập phải có từ 3 đến 32 ký tự')
  .regex(
    /^[a-zA-Z0-9_.-]+$/,
    'Tên đăng nhập chỉ được chứa chữ cái không dấu, số và ký tự _ . -'
  );

const displayNameSchema = z
  .string({ error: 'Vui lòng nhập tên hiển thị' })
  .trim()
  .min(2, 'Tên hiển thị phải có từ 2 đến 50 ký tự')
  .max(50, 'Tên hiển thị phải có từ 2 đến 50 ký tự')
  .refine(
    (val) => !/[<>]/.test(val) && !/[\x00-\x1F\x7F]/.test(val),
    'Tên hiển thị chứa ký tự không hợp lệ'
  );

const passwordSchema = z
  .string({ error: 'Vui lòng nhập mật khẩu' })
  .min(8, 'Mật khẩu phải có tối thiểu 8 ký tự')
  .max(128, 'Mật khẩu tối đa 128 ký tự');

const registerSchema = z.object({
  username: usernameSchema,
  displayName: displayNameSchema,
  password: passwordSchema,
});

const loginSchema = z.object({
  username: z.string({ error: 'Vui lòng nhập tên đăng nhập' }).trim().min(1, 'Vui lòng nhập tên đăng nhập').max(64),
  password: z.string({ error: 'Vui lòng nhập mật khẩu' }).min(1, 'Vui lòng nhập mật khẩu').max(128),
});

function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function setRefreshCookie(res: Response, token: string, config: AppConfig): void {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.nodeEnv === 'production',
    path: '/api/auth',
    maxAge: REFRESH_TOKEN_TTL_MS,
  });
}

function clearRefreshCookie(res: Response, config: AppConfig): void {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.nodeEnv === 'production',
    path: '/api/auth',
  });
}

export interface AuthRouterOptions {
  authService: AuthService;
  config: AppConfig;
  lockoutStore?: LoginLockoutStore;
  disableRateLimit?: boolean;
}

export function createAuthRouter(options: AuthRouterOptions): Router {
  const { authService, config } = options;
  const lockoutStore = options.lockoutStore ?? new LoginLockoutStore(5, 15 * 60 * 1000);
  const router = Router();

  const csrfOriginCheck = createCsrfOriginMiddleware(config.clientOrigin);
  const requireAuth = createRequireAuthMiddleware(authService);
  const authRateLimiter = options.disableRateLimit
    ? (_req: Request, _res: Response, next: () => void) => next()
    : createAuthRateLimiter(30);

  router.post('/register', authRateLimiter, async (req, res, next) => {
    try {
      const body = registerSchema.parse(req.body);
      const bundle = await authService.register(body);
      setRefreshCookie(res, bundle.refreshToken, config);
      res.status(201).json({
        accessToken: bundle.accessToken,
        accessTokenExpiresIn: bundle.accessTokenExpiresIn,
        user: bundle.user,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', authRateLimiter, async (req, res, next) => {
    try {
      const body = loginSchema.parse(req.body);
      const ip = getClientIp(req);
      const lockState = lockoutStore.isLocked(ip, body.username);

      if (lockState.locked) {
        res.setHeader('Retry-After', String(lockState.retryAfterSec));
        throw new AppError(
          429,
          'Bạn đã đăng nhập sai quá nhiều lần. Tài khoản bị khóa tạm thời trong 15 phút.',
          'LOGIN_LOCKED'
        );
      }

      try {
        const bundle = await authService.login(body);
        lockoutStore.clear(ip, body.username);
        setRefreshCookie(res, bundle.refreshToken, config);
        res.status(200).json({
          accessToken: bundle.accessToken,
          accessTokenExpiresIn: bundle.accessTokenExpiresIn,
          user: bundle.user,
        });
      } catch (err) {
        if (err instanceof AppError && err.code === 'INVALID_CREDENTIALS') {
          lockoutStore.recordFailure(ip, body.username);
        }
        throw err;
      }
    } catch (err) {
      next(err);
    }
  });

  router.post('/refresh', csrfOriginCheck, (req, res, next) => {
    try {
      const rawToken =
        typeof req.cookies?.[REFRESH_COOKIE_NAME] === 'string'
          ? (req.cookies[REFRESH_COOKIE_NAME] as string)
          : undefined;

      if (!rawToken) {
        clearRefreshCookie(res, config);
        throw new AppError(401, 'Không tìm thấy phiên đăng nhập', 'MISSING_REFRESH_TOKEN');
      }

      try {
        const bundle = authService.rotateRefreshToken(rawToken);
        setRefreshCookie(res, bundle.refreshToken, config);
        res.status(200).json({
          accessToken: bundle.accessToken,
          accessTokenExpiresIn: bundle.accessTokenExpiresIn,
          user: bundle.user,
        });
      } catch (err) {
        clearRefreshCookie(res, config);
        throw err;
      }
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', csrfOriginCheck, (req, res) => {
    const rawToken =
      typeof req.cookies?.[REFRESH_COOKIE_NAME] === 'string'
        ? (req.cookies[REFRESH_COOKIE_NAME] as string)
        : undefined;
    authService.revokeRefreshToken(rawToken);
    clearRefreshCookie(res, config);
    res.status(200).json({ message: 'Đã đăng xuất thành công' });
  });

  router.post('/logout-all', requireAuth, (req, res) => {
    authService.revokeAllUserSessions(req.authUser!.id);
    clearRefreshCookie(res, config);
    res.status(200).json({ message: 'Đã đăng xuất khỏi mọi thiết bị' });
  });

  return router;
}
