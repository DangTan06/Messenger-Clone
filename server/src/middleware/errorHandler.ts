import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { ZodError } from 'zod';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, message: string, code = 'APP_ERROR') {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({
    error: 'Không tìm thấy tài nguyên yêu cầu',
    code: 'NOT_FOUND',
  });
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
    return;
  }

  if (err instanceof ZodError) {
    const firstIssue = err.issues[0];
    res.status(400).json({
      error: firstIssue?.message ?? 'Dữ liệu đầu vào không hợp lệ',
      code: 'VALIDATION_ERROR',
    });
    return;
  }

  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({
        error: 'Tệp tải lên vượt quá dung lượng cho phép',
        code: 'FILE_TOO_LARGE',
      });
      return;
    }
    res.status(400).json({
      error: 'Không thể tiếp nhận tệp tải lên',
      code: 'UPLOAD_ERROR',
    });
    return;
  }

  // Handle malformed JSON body from express.json()
  if (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    (err as { status?: number }).status === 400
  ) {
    res.status(400).json({
      error: 'Định dạng JSON không hợp lệ',
      code: 'INVALID_JSON',
    });
    return;
  }

  if (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    (err as { status?: number }).status === 413
  ) {
    res.status(413).json({
      error: 'Dữ liệu gửi lên vượt quá giới hạn cho phép',
      code: 'PAYLOAD_TOO_LARGE',
    });
    return;
  }

  // Safe logging: never log request body, headers, cookies, tokens, keys, or message content.
  const errName = err instanceof Error ? err.name : 'UnknownError';
  console.error(`[ERROR] ${req.method} ${req.path} -> 500 (${errName})`);

  res.status(500).json({
    error: 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.',
    code: 'INTERNAL_SERVER_ERROR',
  });
}
