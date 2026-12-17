import path from 'node:path';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
import { AppError } from './errorHandler.js';

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB

export const FORBIDDEN_EXTENSIONS = new Set([
  '.svg',
  '.svgz',
  '.html',
  '.htm',
  '.xhtml',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.exe',
  '.dll',
  '.msi',
  '.bat',
  '.cmd',
  '.sh',
  '.bash',
  '.ps1',
  '.vbs',
  '.scr',
  '.com',
  '.php',
  '.jar',
]);

interface AllowedFileSpec {
  canonicalMime: string;
  acceptedMimes: ReadonlySet<string>;
  isImage: boolean;
  verifyMagicBytes: (buf: Buffer) => boolean;
}

function isPng(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  );
}

function isJpeg(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

function isGif(buf: Buffer): boolean {
  if (buf.length < 6) return false;
  const header = buf.subarray(0, 6).toString('ascii');
  return header === 'GIF87a' || header === 'GIF89a';
}

function isWebp(buf: Buffer): boolean {
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

function isPdf(buf: Buffer): boolean {
  return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
}

function isZipHeader(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  // Standard ZIP local file header (PK\x03\x04) or empty archive (PK\x05\x06)
  return (
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    ((buf[2] === 0x03 && buf[3] === 0x04) || (buf[2] === 0x05 && buf[3] === 0x06))
  );
}

function isDocx(buf: Buffer): boolean {
  if (!isZipHeader(buf)) return false;
  // OOXML Word archives contain "word/" and "[Content_Types].xml"
  return buf.includes(Buffer.from('word/', 'ascii'));
}

function isXlsx(buf: Buffer): boolean {
  if (!isZipHeader(buf)) return false;
  // OOXML Excel archives contain "xl/" and "[Content_Types].xml"
  return buf.includes(Buffer.from('xl/', 'ascii'));
}

function isSafePlainText(buf: Buffer): boolean {
  if (buf.length === 0) return false;
  // Reject binary NUL bytes
  if (buf.includes(0x00)) return false;
  // Reject PE executables (MZ), ELF, Mach-O, shell shebang, ZIP/PDF masquerading as txt
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return false; // MZ
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
    return false; // ELF
  }
  if (isZipHeader(buf) || isPdf(buf) || isPng(buf) || isJpeg(buf) || isGif(buf) || isWebp(buf)) {
    return false;
  }

  // Decode strictly as UTF-8
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const text = decoder.decode(buf);
    const trimmedStart = text.trimStart().toLowerCase();
    // Reject disguised HTML/SVG/script content
    if (
      trimmedStart.startsWith('<!doctype html') ||
      trimmedStart.startsWith('<html') ||
      trimmedStart.startsWith('<svg') ||
      trimmedStart.startsWith('<script')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

const IMAGE_SPECS: Record<string, AllowedFileSpec> = {
  '.png': {
    canonicalMime: 'image/png',
    acceptedMimes: new Set(['image/png']),
    isImage: true,
    verifyMagicBytes: isPng,
  },
  '.jpg': {
    canonicalMime: 'image/jpeg',
    acceptedMimes: new Set(['image/jpeg', 'image/jpg']),
    isImage: true,
    verifyMagicBytes: isJpeg,
  },
  '.jpeg': {
    canonicalMime: 'image/jpeg',
    acceptedMimes: new Set(['image/jpeg', 'image/jpg']),
    isImage: true,
    verifyMagicBytes: isJpeg,
  },
  '.webp': {
    canonicalMime: 'image/webp',
    acceptedMimes: new Set(['image/webp']),
    isImage: true,
    verifyMagicBytes: isWebp,
  },
  '.gif': {
    canonicalMime: 'image/gif',
    acceptedMimes: new Set(['image/gif']),
    isImage: true,
    verifyMagicBytes: isGif,
  },
};

const ATTACHMENT_SPECS: Record<string, AllowedFileSpec> = {
  ...IMAGE_SPECS,
  '.pdf': {
    canonicalMime: 'application/pdf',
    acceptedMimes: new Set(['application/pdf']),
    isImage: false,
    verifyMagicBytes: isPdf,
  },
  '.txt': {
    canonicalMime: 'text/plain',
    acceptedMimes: new Set(['text/plain']),
    isImage: false,
    verifyMagicBytes: isSafePlainText,
  },
  '.zip': {
    canonicalMime: 'application/zip',
    acceptedMimes: new Set(['application/zip', 'application/x-zip-compressed']),
    isImage: false,
    verifyMagicBytes: isZipHeader,
  },
  '.docx': {
    canonicalMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    acceptedMimes: new Set([
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]),
    isImage: false,
    verifyMagicBytes: isDocx,
  },
  '.xlsx': {
    canonicalMime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    acceptedMimes: new Set(['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']),
    isImage: false,
    verifyMagicBytes: isXlsx,
  },
};

export interface ValidatedUploadFile {
  safeOriginalName: string;
  canonicalMime: string;
  isImage: boolean;
  sizeBytes: number;
}

export function sanitizeOriginalFilename(rawName: string): string {
  // Normalize Unicode and strip any directory path segments or control characters
  const base = path.basename(rawName.replace(/\\/g, '/')).normalize('NFC');
  const cleaned = base.replace(/[\x00-\x1F\x7F<>:"/\\|?*]/g, '_').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new AppError(400, 'Tên tệp không hợp lệ', 'INVALID_FILENAME');
  }
  return cleaned.slice(0, 180);
}

export function validateUploadedFile(
  file: Express.Multer.File,
  kind: 'avatar' | 'attachment'
): ValidatedUploadFile {
  const maxBytes = kind === 'avatar' ? MAX_AVATAR_BYTES : MAX_ATTACHMENT_BYTES;
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new AppError(400, 'Tệp tải lên bị trống', 'EMPTY_FILE');
  }
  if (file.buffer.length > maxBytes) {
    throw new AppError(
      413,
      kind === 'avatar'
        ? 'Ảnh đại diện vượt quá giới hạn tối đa 2 MB'
        : 'Tệp đính kèm vượt quá giới hạn tối đa 10 MB',
      'FILE_TOO_LARGE'
    );
  }

  const safeOriginalName = sanitizeOriginalFilename(file.originalname || '');
  const ext = path.extname(safeOriginalName).toLowerCase();

  if (!ext || FORBIDDEN_EXTENSIONS.has(ext)) {
    throw new AppError(400, 'Định dạng tệp này không được phép tải lên', 'UNSUPPORTED_FILE_TYPE');
  }

  const specs = kind === 'avatar' ? IMAGE_SPECS : ATTACHMENT_SPECS;
  const spec = specs[ext];
  if (!spec) {
    throw new AppError(
      400,
      kind === 'avatar'
        ? 'Ảnh đại diện chỉ hỗ trợ định dạng PNG, JPG, WEBP hoặc GIF'
        : 'Chỉ hỗ trợ tải lên ảnh (PNG, JPG, WEBP, GIF) và tệp (PDF, TXT, ZIP, DOCX, XLSX)',
      'UNSUPPORTED_FILE_TYPE'
    );
  }

  const declaredMime = (file.mimetype || '').toLowerCase().split(';')[0]?.trim() ?? '';
  if (!spec.acceptedMimes.has(declaredMime)) {
    throw new AppError(
      400,
      'Loại MIME của tệp không khớp với phần mở rộng cho phép',
      'MIME_MISMATCH'
    );
  }

  if (!spec.verifyMagicBytes(file.buffer)) {
    throw new AppError(
      400,
      'Nội dung tệp không khớp với định dạng khai báo (magic bytes không hợp lệ)',
      'INVALID_FILE_SIGNATURE'
    );
  }

  return {
    safeOriginalName,
    canonicalMime: spec.canonicalMime,
    isImage: spec.isImage,
    sizeBytes: file.buffer.length,
  };
}

export function createMemoryUpload(maxBytes: number) {
  return multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxBytes,
      files: 1,
      fields: 10,
    },
  });
}

export function createUploadRateLimiter(maxPerWindow = 40) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: maxPerWindow,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error: 'Bạn tải lên quá nhiều tệp trong thời gian ngắn. Vui lòng thử lại sau.',
      code: 'UPLOAD_RATE_LIMITED',
    },
  });
}
