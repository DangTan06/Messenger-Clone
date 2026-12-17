import bcrypt from 'bcrypt';
import type Database from 'better-sqlite3';
import { walCheckpoint } from '../db/connection.js';
import { AppError } from '../middleware/errorHandler.js';
import type { AttachmentService } from './attachmentService.js';

export class AccountService {
  private readonly db: Database.Database;
  private readonly attachmentService: AttachmentService;

  constructor(db: Database.Database, attachmentService: AttachmentService) {
    this.db = db;
    this.attachmentService = attachmentService;
  }

  /**
   * Verifies password, deletes the user's account, sessions, messages, AI conversation,
   * encrypted attachment files on disk, preserves multi-user groups by reassigning ownership,
   * and executes a WAL checkpoint with PRAGMA secure_delete=ON.
   */
  public async deleteAccount(
    userId: string,
    password: string
  ): Promise<{ affectedConversationIds: string[] }> {
    const userRow = this.db
      .prepare('SELECT id, password_hash, is_system FROM users WHERE id = ?')
      .get(userId) as { id: string; password_hash: string | null; is_system: number } | undefined;

    if (!userRow || userRow.is_system !== 0 || !userRow.password_hash) {
      throw new AppError(404, 'Không tìm thấy tài khoản', 'USER_NOT_FOUND');
    }

    const passwordOk = await bcrypt.compare(password, userRow.password_hash);
    if (!passwordOk) {
      throw new AppError(401, 'Mật khẩu xác nhận không chính xác', 'INVALID_PASSWORD');
    }

    const storageFilesToRemove = new Set<string>();
    const affectedConversationIds: string[] = [];

    const deleteTx = this.db.transaction(() => {
      // 1. Collect all attachments uploaded by this user (avatars + message attachments)
      const userAttachments = this.db
        .prepare('SELECT storage_name FROM attachments WHERE uploader_id = ?')
        .all(userId) as Array<{ storage_name: string }>;
      for (const a of userAttachments) {
        storageFilesToRemove.add(a.storage_name);
      }

      // 2. Inspect all conversations the user belongs to or created
      const convRows = this.db
        .prepare(
          `SELECT DISTINCT c.id, c.type, c.created_by
           FROM conversations c
           LEFT JOIN conversation_members cm ON cm.conversation_id = c.id
           WHERE cm.user_id = ? OR c.created_by = ?`
        )
        .all(userId, userId) as Array<{ id: string; type: 'direct' | 'group' | 'ai'; created_by: string }>;

      const convsToDelete: string[] = [];

      for (const conv of convRows) {
        if (conv.type === 'ai') {
          convsToDelete.push(conv.id);
          continue;
        }

        const otherMembers = this.db
          .prepare(
            `SELECT cm.user_id, cm.role
             FROM conversation_members cm
             JOIN users u ON u.id = cm.user_id
             WHERE cm.conversation_id = ? AND cm.user_id != ? AND u.is_system = 0
             ORDER BY cm.joined_at ASC`
          )
          .all(conv.id, userId) as Array<{ user_id: string; role: 'admin' | 'member' }>;

        if (otherMembers.length === 0) {
          convsToDelete.push(conv.id);
          continue;
        }

        affectedConversationIds.push(conv.id);

        // Transfer created_by so deleting the user row does not cascade-delete active group/direct chats
        if (conv.created_by === userId) {
          const nextOwner = otherMembers.find((m) => m.role === 'admin') ?? otherMembers[0]!;
          this.db
            .prepare('UPDATE conversations SET created_by = ? WHERE id = ?')
            .run(nextOwner.user_id, conv.id);
        }

        // Ensure group keeps at least one admin
        if (conv.type === 'group' && !otherMembers.some((m) => m.role === 'admin')) {
          this.db
            .prepare(
              `UPDATE conversation_members SET role = 'admin'
               WHERE conversation_id = ? AND user_id = ?`
            )
            .run(conv.id, otherMembers[0]!.user_id);
        }
      }

      // 3. Collect attachments from conversations being deleted completely
      if (convsToDelete.length > 0) {
        const placeholders = convsToDelete.map(() => '?').join(', ');
        const convAttachments = this.db
          .prepare(`SELECT storage_name FROM attachments WHERE conversation_id IN (${placeholders})`)
          .all(...convsToDelete) as Array<{ storage_name: string }>;
        for (const a of convAttachments) {
          storageFilesToRemove.add(a.storage_name);
        }

        this.db
          .prepare(`DELETE FROM conversations WHERE id IN (${placeholders})`)
          .run(...convsToDelete);
      }

      // 4. Explicitly wipe user's own message ciphertexts before row deletion for secure_delete
      this.db
        .prepare(
          `UPDATE messages
           SET content_ciphertext = NULL, content_iv = NULL, content_auth_tag = NULL
           WHERE sender_id = ?`
        )
        .run(userId);

      // 5. Delete sessions, attachments, and user row (cascades remaining memberships/messages/reactions/receipts)
      this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM attachments WHERE uploader_id = ?').run(userId);
      this.db.prepare('DELETE FROM users WHERE id = ? AND is_system = 0').run(userId);
    });

    deleteTx();

    // 6. Remove all encrypted files from disk
    for (const storageName of storageFilesToRemove) {
      this.attachmentService.removeEncryptedFile(storageName);
    }

    // 7. Flush WAL with PRAGMA secure_delete=ON
    walCheckpoint(this.db);

    return { affectedConversationIds };
  }
}
