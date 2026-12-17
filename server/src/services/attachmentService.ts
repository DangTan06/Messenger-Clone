import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { type CryptoService, DecryptionError } from '../crypto/cryptoService.js';
import { walCheckpoint } from '../db/connection.js';
import { AppError } from '../middleware/errorHandler.js';
import { validateUploadedFile } from '../middleware/uploadValidation.js';

const STORAGE_NAME_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$/i;

export interface AttachmentMetadataDTO {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
}

export interface DecryptedAttachmentResult {
  id: string;
  buffer: Buffer;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
}

interface AttachmentRow {
  id: string;
  message_id: string | null;
  conversation_id: string | null;
  uploader_id: string;
  purpose: 'message_file' | 'avatar';
  storage_name: string;
  original_name_ciphertext: Buffer;
  original_name_iv: Buffer;
  original_name_auth_tag: Buffer;
  mime_type: string;
  size_bytes: number;
  file_iv: Buffer;
  file_auth_tag: Buffer;
  encryption_key_id: string;
  encryption_version: number;
  created_at: number;
}

export function isImageMime(mimeType: string): boolean {
  return (
    mimeType === 'image/png' ||
    mimeType === 'image/jpeg' ||
    mimeType === 'image/webp' ||
    mimeType === 'image/gif'
  );
}

export class AttachmentService {
  private readonly db: Database.Database;
  private readonly cryptoService: CryptoService;
  private readonly uploadsDir: string;

  constructor(db: Database.Database, cryptoService: CryptoService, uploadsDir: string) {
    this.db = db;
    this.cryptoService = cryptoService;
    this.uploadsDir = path.resolve(uploadsDir);
    fs.mkdirSync(this.uploadsDir, { recursive: true, mode: 0o700 });
  }

  private resolveSafeUploadPath(storageName: string): string {
    if (!STORAGE_NAME_REGEX.test(storageName)) {
      throw new AppError(400, 'Định danh tệp lưu trữ không hợp lệ', 'INVALID_STORAGE_NAME');
    }
    const resolved = path.resolve(this.uploadsDir, storageName);
    const relative = path.relative(this.uploadsDir, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new AppError(400, 'Đường dẫn tệp không hợp lệ', 'PATH_TRAVERSAL_BLOCKED');
    }
    return resolved;
  }

  public removeEncryptedFile(storageName: string): void {
    try {
      const targetPath = this.resolveSafeUploadPath(storageName);
      fs.rmSync(targetPath, { force: true });
    } catch {
      // Best-effort cleanup
    }
  }

  public decryptAttachmentMetadata(row: {
    id: string;
    uploader_id: string;
    conversation_id: string | null;
    original_name_ciphertext: Buffer;
    original_name_iv: Buffer;
    original_name_auth_tag: Buffer;
    mime_type: string;
    size_bytes: number;
    encryption_version: number;
  }): AttachmentMetadataDTO {
    try {
      const originalName = this.cryptoService.decryptOriginalFilename(
        {
          ciphertext: row.original_name_ciphertext,
          iv: row.original_name_iv,
          authTag: row.original_name_auth_tag,
        },
        {
          attachmentId: row.id,
          uploaderId: row.uploader_id,
          conversationId: row.conversation_id,
          encryptionVersion: row.encryption_version,
        }
      );

      return {
        id: row.id,
        originalName,
        mimeType: row.mime_type,
        sizeBytes: row.size_bytes,
        isImage: isImageMime(row.mime_type),
      };
    } catch (err) {
      if (err instanceof DecryptionError) {
        throw new AppError(500, 'Không thể xác thực dữ liệu tệp đính kèm', 'DECRYPTION_FAILED');
      }
      throw err;
    }
  }

  /**
   * Validates, encrypts in RAM, writes ciphertext to disk, and returns prepared DB fields.
   * Always zeroes out plaintext buffer after encryption.
   */
  public prepareEncryptedAttachment(input: {
    file: Express.Multer.File;
    uploaderId: string;
    conversationId: string | null;
    purpose: 'avatar' | 'message_file';
  }): {
    id: string;
    storageName: string;
    originalNameCiphertext: Buffer;
    originalNameIv: Buffer;
    originalNameAuthTag: Buffer;
    mimeType: string;
    sizeBytes: number;
    isImage: boolean;
    fileIv: Buffer;
    fileAuthTag: Buffer;
    keyId: string;
    encryptionVersion: number;
    originalName: string;
  } {
    const validated = validateUploadedFile(
      input.file,
      input.purpose === 'avatar' ? 'avatar' : 'attachment'
    );

    const attachmentId = crypto.randomUUID();
    const storageName = `${crypto.randomUUID()}.enc`;
    const targetPath = this.resolveSafeUploadPath(storageName);

    const aadInput = {
      attachmentId,
      uploaderId: input.uploaderId,
      conversationId: input.conversationId,
    };

    let encFile;
    let encName;
    try {
      encName = this.cryptoService.encryptOriginalFilename(validated.safeOriginalName, aadInput);
      encFile = this.cryptoService.encryptAttachment(input.file.buffer, aadInput);
    } finally {
      // Wipe plaintext file bytes from RAM as soon as encryption completes
      if (Buffer.isBuffer(input.file.buffer)) {
        input.file.buffer.fill(0);
      }
    }

    fs.writeFileSync(targetPath, encFile.ciphertext, { mode: 0o600 });

    return {
      id: attachmentId,
      storageName,
      originalNameCiphertext: encName.ciphertext,
      originalNameIv: encName.iv,
      originalNameAuthTag: encName.authTag,
      mimeType: validated.canonicalMime,
      sizeBytes: validated.sizeBytes,
      isImage: validated.isImage,
      fileIv: encFile.iv,
      fileAuthTag: encFile.authTag,
      keyId: encFile.keyId,
      encryptionVersion: encFile.encryptionVersion,
      originalName: validated.safeOriginalName,
    };
  }

  public uploadAvatar(userId: string, file: Express.Multer.File): { avatarAttachmentId: string } {
    const prepared = this.prepareEncryptedAttachment({
      file,
      uploaderId: userId,
      conversationId: null,
      purpose: 'avatar',
    });

    const now = Date.now();
    let oldAvatarStorageName: string | null = null;

    try {
      const tx = this.db.transaction(() => {
        const userRow = this.db
          .prepare('SELECT avatar_attachment_id FROM users WHERE id = ? AND is_system = 0')
          .get(userId) as { avatar_attachment_id: string | null } | undefined;

        if (!userRow) {
          throw new AppError(404, 'Không tìm thấy tài khoản', 'USER_NOT_FOUND');
        }

        const previousAvatarId = userRow.avatar_attachment_id;
        if (previousAvatarId) {
          const prevAtt = this.db
            .prepare('SELECT storage_name FROM attachments WHERE id = ?')
            .get(previousAvatarId) as { storage_name: string } | undefined;
          oldAvatarStorageName = prevAtt?.storage_name ?? null;
        }

        this.db
          .prepare(
            `INSERT INTO attachments (
              id, message_id, conversation_id, uploader_id, purpose, storage_name,
              original_name_ciphertext, original_name_iv, original_name_auth_tag,
              mime_type, size_bytes, file_iv, file_auth_tag,
              encryption_key_id, encryption_version, created_at
            ) VALUES (?, NULL, NULL, ?, 'avatar', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            prepared.id,
            userId,
            prepared.storageName,
            prepared.originalNameCiphertext,
            prepared.originalNameIv,
            prepared.originalNameAuthTag,
            prepared.mimeType,
            prepared.sizeBytes,
            prepared.fileIv,
            prepared.fileAuthTag,
            prepared.keyId,
            prepared.encryptionVersion,
            now
          );

        this.db
          .prepare('UPDATE users SET avatar_attachment_id = ?, updated_at = ? WHERE id = ?')
          .run(prepared.id, now, userId);

        if (previousAvatarId) {
          this.db.prepare('DELETE FROM attachments WHERE id = ?').run(previousAvatarId);
        }
      });

      tx();
    } catch (err) {
      this.removeEncryptedFile(prepared.storageName);
      throw err;
    }

    if (oldAvatarStorageName) {
      this.removeEncryptedFile(oldAvatarStorageName);
      walCheckpoint(this.db);
    }

    return { avatarAttachmentId: prepared.id };
  }

  public getDecryptedAttachmentForUser(
    attachmentId: string,
    requesterUserId: string
  ): DecryptedAttachmentResult {
    const row = this.db
      .prepare('SELECT * FROM attachments WHERE id = ?')
      .get(attachmentId) as AttachmentRow | undefined;

    if (!row) {
      throw new AppError(404, 'Không tìm thấy tệp đính kèm', 'NOT_FOUND');
    }

    // Strict authorization check BEFORE reading from disk or decrypting!
    if (row.purpose === 'message_file') {
      if (!row.conversation_id) {
        throw new AppError(403, 'Bạn không có quyền truy cập tệp này', 'FORBIDDEN');
      }
      const isMember = this.db
        .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
        .get(row.conversation_id, requesterUserId);
      if (!isMember) {
        throw new AppError(403, 'Bạn không có quyền tải tệp từ hội thoại này', 'FORBIDDEN');
      }
    }

    const filePath = this.resolveSafeUploadPath(row.storage_name);
    if (!fs.existsSync(filePath)) {
      throw new AppError(404, 'Tệp không còn tồn tại trên máy chủ', 'FILE_NOT_FOUND');
    }

    const ciphertext = fs.readFileSync(filePath);
    const aadInput = {
      attachmentId: row.id,
      uploaderId: row.uploader_id,
      conversationId: row.conversation_id,
      encryptionVersion: row.encryption_version,
    };

    try {
      const originalName = this.cryptoService.decryptOriginalFilename(
        {
          ciphertext: row.original_name_ciphertext,
          iv: row.original_name_iv,
          authTag: row.original_name_auth_tag,
        },
        aadInput
      );

      const plaintextBuffer = this.cryptoService.decryptAttachment(
        {
          ciphertext,
          iv: row.file_iv,
          authTag: row.file_auth_tag,
        },
        aadInput
      );

      return {
        id: row.id,
        buffer: plaintextBuffer,
        originalName,
        mimeType: row.mime_type,
        sizeBytes: row.size_bytes,
        isImage: isImageMime(row.mime_type),
      };
    } catch (err) {
      if (err instanceof DecryptionError) {
        throw new AppError(
          500,
          'Không thể giải mã hoặc xác thực tính toàn vẹn của tệp',
          'DECRYPTION_FAILED'
        );
      }
      throw err;
    }
  }
}
