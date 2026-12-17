import type { NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { AppError } from './errorHandler.js';

export function createCsrfOriginMiddleware(allowedOrigin: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;
    if (!origin || origin !== allowedOrigin) {
      next(new AppError(403, 'Yêu cầu bị từ chối do nguồn truy cập không hợp lệ', 'CSRF_ORIGIN_MISMATCH'));
      return;
    }
    next();
  };
}

export function createGlobalRateLimiter(maxPerMinute = 200) {
  return rateLimit({
    windowMs: 60 * 1000,
    max: maxPerMinute,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error: 'Bạn gửi quá nhiều yêu cầu. Vui lòng thử lại sau giây lát.',
      code: 'RATE_LIMITED',
    },
  });
}

export function createAuthRateLimiter(maxPerWindow = 30) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: maxPerWindow,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error: 'Quá nhiều yêu cầu xác thực. Vui lòng thử lại sau 15 phút.',
      code: 'AUTH_RATE_LIMITED',
    },
  });
}

interface AttemptRecord {
  count: number;
  windowStart: number;
  lockedUntil: number | null;
}

/**
 * Limits failed login attempts to maxAttempts per windowMs per (IP + username) pair.
 */
export class LoginLockoutStore {
  private readonly records = new Map<string, AttemptRecord>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;

  constructor(maxAttempts = 5, windowMs = 15 * 60 * 1000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  private makeKey(ip: string, username: string): string {
    return `${ip}::${username.trim().toLowerCase()}`;
  }

  public isLocked(ip: string, username: string, now = Date.now()): { locked: boolean; retryAfterSec: number } {
    const key = this.makeKey(ip, username);
    const rec = this.records.get(key);
    if (!rec) {
      return { locked: false, retryAfterSec: 0 };
    }

    if (rec.lockedUntil !== null) {
      if (now < rec.lockedUntil) {
        return {
          locked: true,
          retryAfterSec: Math.ceil((rec.lockedUntil - now) / 1000),
        };
      }
      this.records.delete(key);
      return { locked: false, retryAfterSec: 0 };
    }

    if (now - rec.windowStart >= this.windowMs) {
      this.records.delete(key);
      return { locked: false, retryAfterSec: 0 };
    }

    return { locked: false, retryAfterSec: 0 };
  }

  public recordFailure(ip: string, username: string, now = Date.now()): void {
    const key = this.makeKey(ip, username);
    const rec = this.records.get(key);

    if (!rec || now - rec.windowStart >= this.windowMs) {
      const nextCount = 1;
      this.records.set(key, {
        count: nextCount,
        windowStart: now,
        lockedUntil: nextCount >= this.maxAttempts ? now + this.windowMs : null,
      });
      return;
    }

    rec.count += 1;
    if (rec.count >= this.maxAttempts) {
      rec.lockedUntil = now + this.windowMs;
    }
  }

  public clear(ip: string, username: string): void {
    this.records.delete(this.makeKey(ip, username));
  }
}
