import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { type CryptoService, DecryptionError } from '../crypto/cryptoService.js';
import { walCheckpoint } from '../db/connection.js';
import { AI_ASSISTANT_USER_ID } from '../db/schema.js';
import { AppError } from '../middleware/errorHandler.js';
import type { AttachmentMetadataDTO, AttachmentService } from './attachmentService.js';
import type { PresenceService } from './presenceService.js';

export type MessageStatus = 'sent' | 'delivered' | 'read';

export interface MessageSenderDTO {
  id: string;
  username: string;
  displayName: string;
  avatarAttachmentId: string | null;
  isSystem: boolean;
}

export interface MessageReactionDTO {
  emoji: string;
  userIds: string[];
}

export interface ReplyPreviewDTO {
  id: string;
  senderId: string;
  senderDisplayName: string;
  type: 'text' | 'image' | 'file' | 'ai';
  content: string | null;
  isRecalled: boolean;
  hasAttachment: boolean;
}

export interface MessageDTO {
  id: string;
  conversationId: string;
  senderId: string;
  sender: MessageSenderDTO;
  clientMessageId: string | null;
  type: 'text' | 'image' | 'file' | 'ai';
  content: string | null;
  replyToMessageId: string | null;
  replyTo: ReplyPreviewDTO | null;
  attachments: AttachmentMetadataDTO[];
  isRecalled: boolean;
  recalledAt: number | null;
  status: MessageStatus;
  reactions: MessageReactionDTO[];
  createdAt: number;
  updatedAt: number;
}

interface RawMessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  client_message_id: string | null;
  type: 'text' | 'image' | 'file' | 'ai';
  content_ciphertext: Buffer | null;
  content_iv: Buffer | null;
  content_auth_tag: Buffer | null;
  encryption_key_id: string | null;
  encryption_version: number | null;
  reply_to_message_id: string | null;
  is_recalled: number;
  recalled_at: number | null;
  created_at: number;
  updated_at: number;
  sender_username: string;
  sender_display_name: string;
  sender_avatar_attachment_id: string | null;
  sender_is_system: number;
}

interface ReceiptRow {
  message_id: string;
  user_id: string;
  delivered_at: number | null;
  read_at: number | null;
}

interface ReactionRow {
  message_id: string;
  user_id: string;
  emoji: string;
}

interface AttachmentJoinRow {
  id: string;
  message_id: string;
  conversation_id: string | null;
  uploader_id: string;
  original_name_ciphertext: Buffer;
  original_name_iv: Buffer;
  original_name_auth_tag: Buffer;
  mime_type: string;
  size_bytes: number;
  encryption_version: number;
}

export class MessageService {
  private readonly db: Database.Database;
  private readonly cryptoService: CryptoService;
  private readonly presenceService: PresenceService;
  private readonly attachmentService: AttachmentService;

  constructor(
    db: Database.Database,
    cryptoService: CryptoService,
    presenceService: PresenceService,
    attachmentService: AttachmentService
  ) {
    this.db = db;
    this.cryptoService = cryptoService;
    this.presenceService = presenceService;
    this.attachmentService = attachmentService;
  }

  public isConversationMember(conversationId: string, userId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(conversationId, userId);
    return Boolean(row);
  }

  public getConversationType(conversationId: string): 'direct' | 'group' | 'ai' | null {
    const row = this.db
      .prepare('SELECT type FROM conversations WHERE id = ?')
      .get(conversationId) as { type: 'direct' | 'group' | 'ai' } | undefined;
    return row?.type ?? null;
  }

  public getRecentAiHistoryForUser(
    conversationId: string,
    requesterUserId: string,
    excludeMessageId: string,
    limit = 10
  ): Array<{ role: 'user' | 'assistant'; text: string }> {
    this.assertConversationMember(conversationId, requesterUserId);

    const safeLimit = Math.min(Math.max(limit, 1), 10);
    const rows = this.db
      .prepare(
        `SELECT id, conversation_id, sender_id, content_ciphertext, content_iv,
                content_auth_tag, encryption_version, is_recalled
         FROM messages
         WHERE conversation_id = ? AND id != ? AND is_recalled = 0 AND content_ciphertext IS NOT NULL
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      )
      .all(conversationId, excludeMessageId, safeLimit) as Array<{
      id: string;
      conversation_id: string;
      sender_id: string;
      content_ciphertext: Buffer | null;
      content_iv: Buffer | null;
      content_auth_tag: Buffer | null;
      encryption_version: number | null;
      is_recalled: number;
    }>;

    rows.reverse();
    const history: Array<{ role: 'user' | 'assistant'; text: string }> = [];
    for (const row of rows) {
      const content = this.decryptRowContent(row);
      if (!content) continue;
      history.push({
        role: row.sender_id === AI_ASSISTANT_USER_ID ? 'assistant' : 'user',
        text: content.slice(0, 500),
      });
    }
    return history;
  }

  public saveAiReplyMessage(input: {
    conversationId: string;
    content: string;
    replyToMessageId?: string | null;
  }): MessageDTO {
    const trimmed = input.content.trim().slice(0, 2000);
    const messageId = crypto.randomUUID();
    const encrypted = this.cryptoService.encryptMessage(trimmed, {
      messageId,
      conversationId: input.conversationId,
      senderId: AI_ASSISTANT_USER_ID,
    });
    const now = Date.now();
    const replyToId = this.validateReplyTarget(input.conversationId, input.replyToMessageId);

    const members = this.db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(input.conversationId) as { user_id: string }[];

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO messages (
            id, conversation_id, sender_id, client_message_id, type,
            content_ciphertext, content_iv, content_auth_tag,
            encryption_key_id, encryption_version,
            reply_to_message_id, is_recalled, recalled_at, created_at, updated_at
          ) VALUES (?, ?, ?, NULL, 'ai', ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`
        )
        .run(
          messageId,
          input.conversationId,
          AI_ASSISTANT_USER_ID,
          encrypted.ciphertext,
          encrypted.iv,
          encrypted.authTag,
          encrypted.keyId,
          encrypted.encryptionVersion,
          replyToId,
          now,
          now
        );

      this.db
        .prepare('UPDATE conversations SET last_message_at = ?, updated_at = ? WHERE id = ?')
        .run(now, now, input.conversationId);

      const insertReceipt = this.db.prepare(
        `INSERT OR IGNORE INTO message_receipts (message_id, user_id, delivered_at, read_at)
         VALUES (?, ?, ?, NULL)`
      );
      for (const m of members) {
        if (m.user_id === AI_ASSISTANT_USER_ID) continue;
        const deliveredAt = this.presenceService.isOnline(m.user_id) ? now : null;
        insertReceipt.run(messageId, m.user_id, deliveredAt);
      }
    });

    tx();

    const saved = this.getMessageById(messageId);
    if (!saved) {
      throw new AppError(500, 'Không thể lưu phản hồi AI', 'AI_SAVE_FAILED');
    }
    return saved;
  }

  public assertConversationMember(conversationId: string, userId: string): void {
    if (!this.isConversationMember(conversationId, userId)) {
      throw new AppError(403, 'Bạn không có quyền truy cập hội thoại này', 'FORBIDDEN');
    }
  }

  public decryptRowContent(row: {
    id: string;
    conversation_id: string;
    sender_id: string;
    content_ciphertext: Buffer | null;
    content_iv: Buffer | null;
    content_auth_tag: Buffer | null;
    encryption_version: number | null;
    is_recalled: number;
  }): string | null {
    if (row.is_recalled === 1) {
      return null;
    }
    if (!row.content_ciphertext || !row.content_iv || !row.content_auth_tag) {
      return null;
    }

    try {
      return this.cryptoService.decryptMessage(
        {
          ciphertext: row.content_ciphertext,
          iv: row.content_iv,
          authTag: row.content_auth_tag,
        },
        {
          messageId: row.id,
          conversationId: row.conversation_id,
          senderId: row.sender_id,
          encryptionVersion: row.encryption_version ?? 1,
        }
      );
    } catch (err) {
      if (err instanceof DecryptionError) {
        throw new AppError(
          500,
          'Không thể xác thực tính toàn vẹn của dữ liệu tin nhắn',
          'DECRYPTION_FAILED'
        );
      }
      throw err;
    }
  }

  private computeStatus(senderId: string, receipts: ReceiptRow[]): MessageStatus {
    const recipientReceipts = receipts.filter((r) => r.user_id !== senderId);
    if (recipientReceipts.length === 0) {
      return 'sent';
    }
    if (recipientReceipts.some((r) => r.read_at !== null)) {
      return 'read';
    }
    if (recipientReceipts.some((r) => r.delivered_at !== null)) {
      return 'delivered';
    }
    return 'sent';
  }

  private buildReactionsList(rows: ReactionRow[]): MessageReactionDTO[] {
    const emojiMap = new Map<string, string[]>();
    for (const r of rows) {
      const users = emojiMap.get(r.emoji);
      if (users) users.push(r.user_id);
      else emojiMap.set(r.emoji, [r.user_id]);
    }
    return Array.from(emojiMap.entries()).map(([emoji, userIds]) => ({ emoji, userIds }));
  }

  private hydrateMessages(rows: RawMessageRow[]): MessageDTO[] {
    if (rows.length === 0) {
      return [];
    }

    const messageIds = rows.map((r) => r.id);
    const placeholders = messageIds.map(() => '?').join(', ');

    const receiptRows = this.db
      .prepare(
        `SELECT message_id, user_id, delivered_at, read_at
         FROM message_receipts
         WHERE message_id IN (${placeholders})`
      )
      .all(...messageIds) as ReceiptRow[];

    const reactionRows = this.db
      .prepare(
        `SELECT message_id, user_id, emoji
         FROM reactions
         WHERE message_id IN (${placeholders})
         ORDER BY created_at ASC`
      )
      .all(...messageIds) as ReactionRow[];

    const attachmentRows = this.db
      .prepare(
        `SELECT id, message_id, conversation_id, uploader_id,
                original_name_ciphertext, original_name_iv, original_name_auth_tag,
                mime_type, size_bytes, encryption_version
         FROM attachments
         WHERE message_id IN (${placeholders})
         ORDER BY created_at ASC`
      )
      .all(...messageIds) as AttachmentJoinRow[];

    // Hydrate reply targets in one batch query
    const replyIds = Array.from(
      new Set(rows.map((r) => r.reply_to_message_id).filter((id): id is string => Boolean(id)))
    );
    const replyPreviewMap = new Map<string, ReplyPreviewDTO>();
    if (replyIds.length > 0) {
      const replyPlaceholders = replyIds.map(() => '?').join(', ');
      const replyRows = this.db
        .prepare(
          `SELECT m.id, m.conversation_id, m.sender_id, m.type,
                  m.content_ciphertext, m.content_iv, m.content_auth_tag,
                  m.encryption_version, m.is_recalled,
                  u.display_name AS sender_display_name,
                  (SELECT COUNT(*) FROM attachments a WHERE a.message_id = m.id) AS att_count
           FROM messages m
           JOIN users u ON u.id = m.sender_id
           WHERE m.id IN (${replyPlaceholders})`
        )
        .all(...replyIds) as Array<{
        id: string;
        conversation_id: string;
        sender_id: string;
        type: 'text' | 'image' | 'file' | 'ai';
        content_ciphertext: Buffer | null;
        content_iv: Buffer | null;
        content_auth_tag: Buffer | null;
        encryption_version: number | null;
        is_recalled: number;
        sender_display_name: string;
        att_count: number;
      }>;

      for (const rr of replyRows) {
        replyPreviewMap.set(rr.id, {
          id: rr.id,
          senderId: rr.sender_id,
          senderDisplayName: rr.sender_display_name,
          type: rr.type,
          content: this.decryptRowContent(rr),
          isRecalled: rr.is_recalled === 1,
          hasAttachment: rr.att_count > 0,
        });
      }
    }

    const receiptsByMsg = new Map<string, ReceiptRow[]>();
    for (const r of receiptRows) {
      const list = receiptsByMsg.get(r.message_id);
      if (list) list.push(r);
      else receiptsByMsg.set(r.message_id, [r]);
    }

    const reactionsByMsg = new Map<string, ReactionRow[]>();
    for (const r of reactionRows) {
      const list = reactionsByMsg.get(r.message_id);
      if (list) list.push(r);
      else reactionsByMsg.set(r.message_id, [r]);
    }

    const attachmentsByMsg = new Map<string, AttachmentMetadataDTO[]>();
    for (const a of attachmentRows) {
      const dto = this.attachmentService.decryptAttachmentMetadata(a);
      const list = attachmentsByMsg.get(a.message_id);
      if (list) list.push(dto);
      else attachmentsByMsg.set(a.message_id, [dto]);
    }

    return rows.map((row) => {
      const content = this.decryptRowContent(row);
      const receipts = receiptsByMsg.get(row.id) ?? [];
      const reactions = this.buildReactionsList(reactionsByMsg.get(row.id) ?? []);
      const attachments = row.is_recalled === 1 ? [] : (attachmentsByMsg.get(row.id) ?? []);
      const replyTo = row.reply_to_message_id
        ? (replyPreviewMap.get(row.reply_to_message_id) ?? null)
        : null;

      return {
        id: row.id,
        conversationId: row.conversation_id,
        senderId: row.sender_id,
        sender: {
          id: row.sender_id,
          username: row.sender_username,
          displayName: row.sender_display_name,
          avatarAttachmentId: row.sender_avatar_attachment_id,
          isSystem: row.sender_is_system === 1,
        },
        clientMessageId: row.client_message_id,
        type: row.type,
        content,
        replyToMessageId: row.reply_to_message_id,
        replyTo,
        attachments,
        isRecalled: row.is_recalled === 1,
        recalledAt: row.recalled_at,
        status: this.computeStatus(row.sender_id, receipts),
        reactions,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  }

  public getMessageById(messageId: string): MessageDTO | null {
    const row = this.db
      .prepare(
        `SELECT m.*, u.username AS sender_username, u.display_name AS sender_display_name,
                u.avatar_attachment_id AS sender_avatar_attachment_id, u.is_system AS sender_is_system
         FROM messages m
         JOIN users u ON u.id = m.sender_id
         WHERE m.id = ?`
      )
      .get(messageId) as RawMessageRow | undefined;

    if (!row) return null;
    const hydrated = this.hydrateMessages([row]);
    return hydrated[0] ?? null;
  }

  public getMessagesForUser(
    conversationId: string,
    userId: string,
    options: { before?: number; beforeId?: string; limit?: number } = {}
  ): { messages: MessageDTO[]; hasMore: boolean } {
    this.assertConversationMember(conversationId, userId);

    const limit = Math.min(Math.max(options.limit ?? 30, 1), 50);
    const fetchLimit = limit + 1;

    let rows: RawMessageRow[];
    if (options.before !== undefined && options.beforeId) {
      rows = this.db
        .prepare(
          `SELECT m.*, u.username AS sender_username, u.display_name AS sender_display_name,
                  u.avatar_attachment_id AS sender_avatar_attachment_id, u.is_system AS sender_is_system
           FROM messages m
           JOIN users u ON u.id = m.sender_id
           WHERE m.conversation_id = ?
             AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT ?`
        )
        .all(conversationId, options.before, options.before, options.beforeId, fetchLimit) as RawMessageRow[];
    } else if (options.before !== undefined) {
      rows = this.db
        .prepare(
          `SELECT m.*, u.username AS sender_username, u.display_name AS sender_display_name,
                  u.avatar_attachment_id AS sender_avatar_attachment_id, u.is_system AS sender_is_system
           FROM messages m
           JOIN users u ON u.id = m.sender_id
           WHERE m.conversation_id = ? AND m.created_at < ?
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT ?`
        )
        .all(conversationId, options.before, fetchLimit) as RawMessageRow[];
    } else {
      rows = this.db
        .prepare(
          `SELECT m.*, u.username AS sender_username, u.display_name AS sender_display_name,
                  u.avatar_attachment_id AS sender_avatar_attachment_id, u.is_system AS sender_is_system
           FROM messages m
           JOIN users u ON u.id = m.sender_id
           WHERE m.conversation_id = ?
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT ?`
        )
        .all(conversationId, fetchLimit) as RawMessageRow[];
    }

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    pageRows.reverse();

    return {
      messages: this.hydrateMessages(pageRows),
      hasMore,
    };
  }

  private validateReplyTarget(conversationId: string, replyToMessageId?: string | null): string | null {
    if (!replyToMessageId) return null;
    const target = this.db
      .prepare('SELECT id FROM messages WHERE id = ? AND conversation_id = ?')
      .get(replyToMessageId, conversationId) as { id: string } | undefined;
    if (!target) {
      throw new AppError(400, 'Tin nhắn được trả lời không tồn tại trong hội thoại này', 'INVALID_REPLY');
    }
    return target.id;
  }

  public sendTextMessage(input: {
    conversationId: string;
    senderId: string;
    content: string;
    clientMessageId?: string | null;
    replyToMessageId?: string | null;
    type?: 'text' | 'ai';
  }): { message: MessageDTO; deduplicated: boolean } {
    this.assertConversationMember(input.conversationId, input.senderId);

    const trimmed = input.content.trim();
    if (trimmed.length === 0 || trimmed.length > 2000) {
      throw new AppError(400, 'Nội dung tin nhắn phải từ 1 đến 2000 ký tự', 'INVALID_MESSAGE');
    }

    if (input.clientMessageId) {
      const existing = this.db
        .prepare(
          `SELECT id FROM messages
           WHERE conversation_id = ? AND sender_id = ? AND client_message_id = ?`
        )
        .get(input.conversationId, input.senderId, input.clientMessageId) as
        | { id: string }
        | undefined;

      if (existing) {
        const msg = this.getMessageById(existing.id);
        if (msg) {
          return { message: msg, deduplicated: true };
        }
      }
    }

    const replyToId = this.validateReplyTarget(input.conversationId, input.replyToMessageId);
    const messageId = crypto.randomUUID();
    const encrypted = this.cryptoService.encryptMessage(trimmed, {
      messageId,
      conversationId: input.conversationId,
      senderId: input.senderId,
    });
    const now = Date.now();
    const messageType = input.type ?? 'text';

    const members = this.db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(input.conversationId) as { user_id: string }[];

    const saveTx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO messages (
            id, conversation_id, sender_id, client_message_id, type,
            content_ciphertext, content_iv, content_auth_tag,
            encryption_key_id, encryption_version,
            reply_to_message_id, is_recalled, recalled_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`
        )
        .run(
          messageId,
          input.conversationId,
          input.senderId,
          input.clientMessageId ?? null,
          messageType,
          encrypted.ciphertext,
          encrypted.iv,
          encrypted.authTag,
          encrypted.keyId,
          encrypted.encryptionVersion,
          replyToId,
          now,
          now
        );

      this.db
        .prepare('UPDATE conversations SET last_message_at = ?, updated_at = ? WHERE id = ?')
        .run(now, now, input.conversationId);

      this.db
        .prepare(
          `UPDATE conversation_members
           SET last_read_message_id = ?
           WHERE conversation_id = ? AND user_id = ?`
        )
        .run(messageId, input.conversationId, input.senderId);

      const insertReceipt = this.db.prepare(
        `INSERT OR IGNORE INTO message_receipts (message_id, user_id, delivered_at, read_at)
         VALUES (?, ?, ?, NULL)`
      );
      for (const m of members) {
        if (m.user_id === input.senderId) continue;
        const deliveredAt = this.presenceService.isOnline(m.user_id) ? now : null;
        insertReceipt.run(messageId, m.user_id, deliveredAt);
      }
    });

    saveTx();

    const saved = this.getMessageById(messageId);
    if (!saved) {
      throw new AppError(500, 'Không thể lưu tin nhắn', 'MESSAGE_SAVE_FAILED');
    }
    return { message: saved, deduplicated: false };
  }

  public sendMessageWithAttachment(input: {
    conversationId: string;
    senderId: string;
    content?: string | null;
    file?: Express.Multer.File;
    clientMessageId?: string | null;
    replyToMessageId?: string | null;
  }): { message: MessageDTO; deduplicated: boolean } {
    this.assertConversationMember(input.conversationId, input.senderId);

    const trimmed = (input.content ?? '').trim();
    if (!input.file && trimmed.length === 0) {
      throw new AppError(400, 'Vui lòng nhập nội dung hoặc đính kèm tệp', 'EMPTY_MESSAGE');
    }
    if (trimmed.length > 2000) {
      throw new AppError(400, 'Nội dung tin nhắn tối đa 2000 ký tự', 'INVALID_MESSAGE');
    }

    if (!input.file) {
      return this.sendTextMessage({
        conversationId: input.conversationId,
        senderId: input.senderId,
        content: trimmed,
        clientMessageId: input.clientMessageId,
        replyToMessageId: input.replyToMessageId,
      });
    }

    if (input.clientMessageId) {
      const existing = this.db
        .prepare(
          `SELECT id FROM messages
           WHERE conversation_id = ? AND sender_id = ? AND client_message_id = ?`
        )
        .get(input.conversationId, input.senderId, input.clientMessageId) as
        | { id: string }
        | undefined;

      if (existing) {
        if (Buffer.isBuffer(input.file.buffer)) input.file.buffer.fill(0);
        const msg = this.getMessageById(existing.id);
        if (msg) {
          return { message: msg, deduplicated: true };
        }
      }
    }

    const replyToId = this.validateReplyTarget(input.conversationId, input.replyToMessageId);
    const prepared = this.attachmentService.prepareEncryptedAttachment({
      file: input.file,
      uploaderId: input.senderId,
      conversationId: input.conversationId,
      purpose: 'message_file',
    });

    const messageId = crypto.randomUUID();
    const messageType: 'image' | 'file' = prepared.isImage ? 'image' : 'file';
    const encryptedCaption =
      trimmed.length > 0
        ? this.cryptoService.encryptMessage(trimmed, {
            messageId,
            conversationId: input.conversationId,
            senderId: input.senderId,
          })
        : null;

    const now = Date.now();
    const members = this.db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(input.conversationId) as { user_id: string }[];

    try {
      const saveTx = this.db.transaction(() => {
        this.db
          .prepare(
            `INSERT INTO messages (
              id, conversation_id, sender_id, client_message_id, type,
              content_ciphertext, content_iv, content_auth_tag,
              encryption_key_id, encryption_version,
              reply_to_message_id, is_recalled, recalled_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`
          )
          .run(
            messageId,
            input.conversationId,
            input.senderId,
            input.clientMessageId ?? null,
            messageType,
            encryptedCaption ? encryptedCaption.ciphertext : null,
            encryptedCaption ? encryptedCaption.iv : null,
            encryptedCaption ? encryptedCaption.authTag : null,
            encryptedCaption ? encryptedCaption.keyId : null,
            encryptedCaption ? encryptedCaption.encryptionVersion : null,
            replyToId,
            now,
            now
          );

        this.db
          .prepare(
            `INSERT INTO attachments (
              id, message_id, conversation_id, uploader_id, purpose, storage_name,
              original_name_ciphertext, original_name_iv, original_name_auth_tag,
              mime_type, size_bytes, file_iv, file_auth_tag,
              encryption_key_id, encryption_version, created_at
            ) VALUES (?, ?, ?, ?, 'message_file', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            prepared.id,
            messageId,
            input.conversationId,
            input.senderId,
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
          .prepare('UPDATE conversations SET last_message_at = ?, updated_at = ? WHERE id = ?')
          .run(now, now, input.conversationId);

        this.db
          .prepare(
            `UPDATE conversation_members
             SET last_read_message_id = ?
             WHERE conversation_id = ? AND user_id = ?`
          )
          .run(messageId, input.conversationId, input.senderId);

        const insertReceipt = this.db.prepare(
          `INSERT OR IGNORE INTO message_receipts (message_id, user_id, delivered_at, read_at)
           VALUES (?, ?, ?, NULL)`
        );
        for (const m of members) {
          if (m.user_id === input.senderId) continue;
          const deliveredAt = this.presenceService.isOnline(m.user_id) ? now : null;
          insertReceipt.run(messageId, m.user_id, deliveredAt);
        }
      });

      saveTx();
    } catch (err) {
      this.attachmentService.removeEncryptedFile(prepared.storageName);
      throw err;
    }

    const saved = this.getMessageById(messageId);
    if (!saved) {
      throw new AppError(500, 'Không thể lưu tin nhắn đính kèm', 'MESSAGE_SAVE_FAILED');
    }
    return { message: saved, deduplicated: false };
  }

  public toggleReaction(
    messageId: string,
    userId: string,
    emoji: string
  ): { conversationId: string; messageId: string; reactions: MessageReactionDTO[] } {
    const msgRow = this.db
      .prepare('SELECT id, conversation_id, is_recalled FROM messages WHERE id = ?')
      .get(messageId) as { id: string; conversation_id: string; is_recalled: number } | undefined;

    if (!msgRow) {
      throw new AppError(404, 'Không tìm thấy tin nhắn', 'NOT_FOUND');
    }

    this.assertConversationMember(msgRow.conversation_id, userId);

    if (msgRow.is_recalled === 1) {
      throw new AppError(400, 'Không thể bày tỏ cảm xúc với tin nhắn đã thu hồi', 'MESSAGE_RECALLED');
    }

    const existing = this.db
      .prepare('SELECT 1 FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
      .get(messageId, userId, emoji);

    if (existing) {
      this.db
        .prepare('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
        .run(messageId, userId, emoji);
    } else {
      this.db
        .prepare(
          'INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)'
        )
        .run(messageId, userId, emoji, Date.now());
    }

    const rows = this.db
      .prepare(
        `SELECT message_id, user_id, emoji
         FROM reactions WHERE message_id = ? ORDER BY created_at ASC`
      )
      .all(messageId) as ReactionRow[];

    return {
      conversationId: msgRow.conversation_id,
      messageId,
      reactions: this.buildReactionsList(rows),
    };
  }

  public recallMessage(
    messageId: string,
    requesterUserId: string
  ): { conversationId: string; messageId: string; recalledAt: number } {
    const msgRow = this.db
      .prepare('SELECT id, conversation_id, sender_id, is_recalled FROM messages WHERE id = ?')
      .get(messageId) as
      | { id: string; conversation_id: string; sender_id: string; is_recalled: number }
      | undefined;

    if (!msgRow) {
      throw new AppError(404, 'Không tìm thấy tin nhắn', 'NOT_FOUND');
    }

    this.assertConversationMember(msgRow.conversation_id, requesterUserId);

    if (msgRow.sender_id !== requesterUserId) {
      throw new AppError(403, 'Bạn chỉ có thể thu hồi tin nhắn do chính mình gửi', 'FORBIDDEN');
    }

    const now = Date.now();
    if (msgRow.is_recalled === 1) {
      return { conversationId: msgRow.conversation_id, messageId, recalledAt: now };
    }

    const attachments = this.db
      .prepare('SELECT storage_name FROM attachments WHERE message_id = ?')
      .all(messageId) as Array<{ storage_name: string }>;

    const recallTx = this.db.transaction(() => {
      // Truly delete ciphertext, IV, auth tag, and key metadata; keep row marked recalled
      this.db
        .prepare(
          `UPDATE messages
           SET content_ciphertext = NULL,
               content_iv = NULL,
               content_auth_tag = NULL,
               encryption_key_id = NULL,
               encryption_version = NULL,
               is_recalled = 1,
               recalled_at = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(now, now, messageId);

      this.db.prepare('DELETE FROM reactions WHERE message_id = ?').run(messageId);
      this.db.prepare('DELETE FROM attachments WHERE message_id = ?').run(messageId);
    });

    recallTx();

    // Delete physical encrypted attachment files from disk
    for (const att of attachments) {
      this.attachmentService.removeEncryptedFile(att.storage_name);
    }

    // Flush WAL with PRAGMA secure_delete=ON active
    walCheckpoint(this.db);

    return {
      conversationId: msgRow.conversation_id,
      messageId,
      recalledAt: now,
    };
  }

  public markPendingMessagesDelivered(
    userId: string
  ): Array<{ conversationId: string; messageIds: string[] }> {
    const now = Date.now();
    const undelivered = this.db
      .prepare(
        `SELECT mr.message_id, m.conversation_id
         FROM message_receipts mr
         JOIN messages m ON m.id = mr.message_id
         WHERE mr.user_id = ? AND mr.delivered_at IS NULL`
      )
      .all(userId) as Array<{ message_id: string; conversation_id: string }>;

    if (undelivered.length === 0) {
      return [];
    }

    this.db
      .prepare('UPDATE message_receipts SET delivered_at = ? WHERE user_id = ? AND delivered_at IS NULL')
      .run(now, userId);

    const byConv = new Map<string, string[]>();
    for (const row of undelivered) {
      const list = byConv.get(row.conversation_id);
      if (list) list.push(row.message_id);
      else byConv.set(row.conversation_id, [row.message_id]);
    }

    return Array.from(byConv.entries()).map(([conversationId, messageIds]) => ({
      conversationId,
      messageIds,
    }));
  }

  public markConversationRead(
    conversationId: string,
    userId: string,
    upToMessageId?: string
  ): { messageIds: string[]; lastReadMessageId: string | null; readAt: number } {
    this.assertConversationMember(conversationId, userId);

    const now = Date.now();
    let cutoffCreatedAt = now;
    let targetMsgId: string | null = null;

    if (upToMessageId) {
      const target = this.db
        .prepare('SELECT id, created_at FROM messages WHERE id = ? AND conversation_id = ?')
        .get(upToMessageId, conversationId) as { id: string; created_at: number } | undefined;
      if (!target) {
        throw new AppError(404, 'Không tìm thấy tin nhắn cần đánh dấu đã đọc', 'NOT_FOUND');
      }
      cutoffCreatedAt = target.created_at;
      targetMsgId = target.id;
    } else {
      const latest = this.db
        .prepare(
          'SELECT id, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1'
        )
        .get(conversationId) as { id: string; created_at: number } | undefined;
      if (latest) {
        cutoffCreatedAt = latest.created_at;
        targetMsgId = latest.id;
      }
    }

    const unreadRows = this.db
      .prepare(
        `SELECT mr.message_id
         FROM message_receipts mr
         JOIN messages m ON m.id = mr.message_id
         WHERE mr.user_id = ? AND m.conversation_id = ? AND m.created_at <= ? AND mr.read_at IS NULL`
      )
      .all(userId, conversationId, cutoffCreatedAt) as Array<{ message_id: string }>;

    const tx = this.db.transaction(() => {
      if (unreadRows.length > 0) {
        this.db
          .prepare(
            `UPDATE message_receipts
             SET delivered_at = COALESCE(delivered_at, ?), read_at = ?
             WHERE user_id = ?
               AND read_at IS NULL
               AND message_id IN (
                 SELECT id FROM messages WHERE conversation_id = ? AND created_at <= ?
               )`
          )
          .run(now, now, userId, conversationId, cutoffCreatedAt);
      }

      if (targetMsgId) {
        this.db
          .prepare(
            `UPDATE conversation_members
             SET last_read_message_id = ?
             WHERE conversation_id = ? AND user_id = ?`
          )
          .run(targetMsgId, conversationId, userId);
      }
    });

    tx();

    return {
      messageIds: unreadRows.map((r) => r.message_id),
      lastReadMessageId: targetMsgId,
      readAt: now,
    };
  }
}
