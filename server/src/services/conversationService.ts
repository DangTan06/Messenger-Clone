import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { AppError } from '../middleware/errorHandler.js';
import type { MessageService } from './messageService.js';
import type { PresenceService } from './presenceService.js';

export interface ConversationMemberDTO {
  id: string;
  username: string;
  displayName: string;
  avatarAttachmentId: string | null;
  role: 'admin' | 'member';
  isSystem: boolean;
  isOnline: boolean;
  lastSeenAt: number | null;
  joinedAt: number;
}

export interface ConversationLastMessageDTO {
  id: string;
  senderId: string;
  senderDisplayName: string;
  type: 'text' | 'image' | 'file' | 'ai';
  content: string | null;
  isRecalled: boolean;
  createdAt: number;
}

export interface ConversationDTO {
  id: string;
  type: 'direct' | 'group' | 'ai';
  name: string | null;
  createdBy: string;
  lastMessageAt: number | null;
  createdAt: number;
  updatedAt: number;
  members: ConversationMemberDTO[];
  lastMessage: ConversationLastMessageDTO | null;
  unreadCount: number;
}

export interface UserSearchResultDTO {
  id: string;
  username: string;
  displayName: string;
  avatarAttachmentId: string | null;
  isOnline: boolean;
  lastSeenAt: number | null;
}

interface ConversationRow {
  id: string;
  type: 'direct' | 'group' | 'ai';
  name: string | null;
  created_by: string;
  last_message_at: number | null;
  created_at: number;
  updated_at: number;
}

interface MemberJoinRow {
  conversation_id: string;
  user_id: string;
  role: 'admin' | 'member';
  joined_at: number;
  username: string;
  display_name: string;
  avatar_attachment_id: string | null;
  is_system: number;
  last_seen_at: number | null;
}

interface LastMessageJoinRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  sender_display_name: string;
  type: 'text' | 'image' | 'file' | 'ai';
  content_ciphertext: Buffer | null;
  content_iv: Buffer | null;
  content_auth_tag: Buffer | null;
  encryption_version: number | null;
  is_recalled: number;
  created_at: number;
}

function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

export class ConversationService {
  private readonly db: Database.Database;
  private readonly messageService: MessageService;
  private readonly presenceService: PresenceService;

  constructor(
    db: Database.Database,
    messageService: MessageService,
    presenceService: PresenceService
  ) {
    this.db = db;
    this.messageService = messageService;
    this.presenceService = presenceService;
  }

  public getUserConversationIds(userId: string): string[] {
    const rows = this.db
      .prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?')
      .all(userId) as Array<{ conversation_id: string }>;
    return rows.map((r) => r.conversation_id);
  }

  public getConversationMemberIds(conversationId: string): string[] {
    const rows = this.db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(conversationId) as Array<{ user_id: string }>;
    return rows.map((r) => r.user_id);
  }

  public getRelatedPeerUserIds(userId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT cm2.user_id
         FROM conversation_members cm1
         JOIN conversation_members cm2 ON cm1.conversation_id = cm2.conversation_id
         JOIN users u ON u.id = cm2.user_id
         WHERE cm1.user_id = ? AND cm2.user_id != ? AND u.is_system = 0`
      )
      .all(userId, userId) as Array<{ user_id: string }>;
    return rows.map((r) => r.user_id);
  }

  private hydrateConversations(rows: ConversationRow[], currentUserId: string): ConversationDTO[] {
    if (rows.length === 0) {
      return [];
    }

    const convIds = rows.map((r) => r.id);
    const placeholders = convIds.map(() => '?').join(', ');

    const memberRows = this.db
      .prepare(
        `SELECT cm.conversation_id, cm.user_id, cm.role, cm.joined_at,
                u.username, u.display_name, u.avatar_attachment_id, u.is_system, u.last_seen_at
         FROM conversation_members cm
         JOIN users u ON u.id = cm.user_id
         WHERE cm.conversation_id IN (${placeholders})
         ORDER BY cm.joined_at ASC`
      )
      .all(...convIds) as MemberJoinRow[];

    const membersByConv = new Map<string, ConversationMemberDTO[]>();
    for (const m of memberRows) {
      const dto: ConversationMemberDTO = {
        id: m.user_id,
        username: m.username,
        displayName: m.display_name,
        avatarAttachmentId: m.avatar_attachment_id,
        role: m.role,
        isSystem: m.is_system === 1,
        isOnline: m.is_system === 1 ? true : this.presenceService.isOnline(m.user_id),
        lastSeenAt: m.last_seen_at,
        joinedAt: m.joined_at,
      };
      const list = membersByConv.get(m.conversation_id);
      if (list) list.push(dto);
      else membersByConv.set(m.conversation_id, [dto]);
    }

    const unreadRows = this.db
      .prepare(
        `SELECT m.conversation_id, COUNT(*) AS unread_count
         FROM message_receipts mr
         JOIN messages m ON m.id = mr.message_id
         WHERE mr.user_id = ? AND mr.read_at IS NULL AND m.conversation_id IN (${placeholders})
         GROUP BY m.conversation_id`
      )
      .all(currentUserId, ...convIds) as Array<{ conversation_id: string; unread_count: number }>;

    const unreadMap = new Map<string, number>();
    for (const u of unreadRows) {
      unreadMap.set(u.conversation_id, u.unread_count);
    }

    const lastMsgStmt = this.db.prepare(
      `SELECT m.id, m.conversation_id, m.sender_id, u.display_name AS sender_display_name,
              m.type, m.content_ciphertext, m.content_iv, m.content_auth_tag,
              m.encryption_version, m.is_recalled, m.created_at
       FROM messages m
       JOIN users u ON u.id = m.sender_id
       WHERE m.conversation_id = ?
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT 1`
    );

    return rows.map((row) => {
      const lastRaw = lastMsgStmt.get(row.id) as LastMessageJoinRow | undefined;
      let lastMessage: ConversationLastMessageDTO | null = null;
      if (lastRaw) {
        const decryptedContent = this.messageService.decryptRowContent(lastRaw);
        lastMessage = {
          id: lastRaw.id,
          senderId: lastRaw.sender_id,
          senderDisplayName: lastRaw.sender_display_name,
          type: lastRaw.type,
          content: decryptedContent,
          isRecalled: lastRaw.is_recalled === 1,
          createdAt: lastRaw.created_at,
        };
      }

      return {
        id: row.id,
        type: row.type,
        name: row.name,
        createdBy: row.created_by,
        lastMessageAt: row.last_message_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        members: membersByConv.get(row.id) ?? [],
        lastMessage,
        unreadCount: unreadMap.get(row.id) ?? 0,
      };
    });
  }

  public listUserConversations(userId: string): ConversationDTO[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.type, c.name, c.created_by, c.last_message_at, c.created_at, c.updated_at
         FROM conversations c
         JOIN conversation_members cm ON cm.conversation_id = c.id
         WHERE cm.user_id = ?
         ORDER BY COALESCE(c.last_message_at, c.created_at) DESC, c.created_at DESC`
      )
      .all(userId) as ConversationRow[];

    return this.hydrateConversations(rows, userId);
  }

  public getConversationForUser(conversationId: string, userId: string): ConversationDTO {
    this.messageService.assertConversationMember(conversationId, userId);

    const row = this.db
      .prepare(
        `SELECT id, type, name, created_by, last_message_at, created_at, updated_at
         FROM conversations WHERE id = ?`
      )
      .get(conversationId) as ConversationRow | undefined;

    if (!row) {
      throw new AppError(404, 'Không tìm thấy cuộc trò chuyện', 'NOT_FOUND');
    }

    const hydrated = this.hydrateConversations([row], userId);
    const first = hydrated[0];
    if (!first) {
      throw new AppError(404, 'Không tìm thấy cuộc trò chuyện', 'NOT_FOUND');
    }
    return first;
  }

  public createOrGetDirectConversation(
    currentUserId: string,
    targetUserId: string
  ): { conversation: ConversationDTO; created: boolean } {
    if (currentUserId === targetUserId) {
      throw new AppError(400, 'Không thể tạo cuộc trò chuyện 1-1 với chính bạn', 'INVALID_TARGET');
    }

    const targetUser = this.db
      .prepare('SELECT id, is_system FROM users WHERE id = ?')
      .get(targetUserId) as { id: string; is_system: number } | undefined;

    if (!targetUser || targetUser.is_system === 1) {
      throw new AppError(404, 'Không tìm thấy người dùng', 'USER_NOT_FOUND');
    }

    const directKey = [currentUserId, targetUserId].sort().join(':');
    const existing = this.db
      .prepare('SELECT id FROM conversations WHERE direct_key = ?')
      .get(directKey) as { id: string } | undefined;

    if (existing) {
      return {
        conversation: this.getConversationForUser(existing.id, currentUserId),
        created: false,
      };
    }

    const conversationId = crypto.randomUUID();
    const now = Date.now();

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO conversations (
            id, type, name, direct_key, created_by, last_message_at, created_at, updated_at
          ) VALUES (?, 'direct', NULL, ?, ?, ?, ?, ?)`
        )
        .run(conversationId, directKey, currentUserId, now, now, now);

      const addMember = this.db.prepare(
        `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_message_id)
         VALUES (?, ?, 'member', ?, NULL)`
      );
      addMember.run(conversationId, currentUserId, now);
      addMember.run(conversationId, targetUserId, now);
    });

    try {
      tx();
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed: conversations.direct_key')) {
        const raceExisting = this.db
          .prepare('SELECT id FROM conversations WHERE direct_key = ?')
          .get(directKey) as { id: string } | undefined;
        if (raceExisting) {
          return {
            conversation: this.getConversationForUser(raceExisting.id, currentUserId),
            created: false,
          };
        }
      }
      throw err;
    }

    return {
      conversation: this.getConversationForUser(conversationId, currentUserId),
      created: true,
    };
  }

  public searchUsers(currentUserId: string, query: string, limit = 20): UserSearchResultDTO[] {
    const trimmed = query.trim();
    const safeLimit = Math.min(Math.max(limit, 1), 30);

    const rows =
      trimmed.length === 0
        ? (this.db
            .prepare(
              `SELECT id, username, display_name, avatar_attachment_id, last_seen_at
               FROM users
               WHERE is_system = 0 AND id != ?
               ORDER BY display_name ASC
               LIMIT ?`
            )
            .all(currentUserId, safeLimit) as Array<{
            id: string;
            username: string;
            display_name: string;
            avatar_attachment_id: string | null;
            last_seen_at: number | null;
          }>)
        : (this.db
            .prepare(
              `SELECT id, username, display_name, avatar_attachment_id, last_seen_at
               FROM users
               WHERE is_system = 0 AND id != ?
                 AND (LOWER(username) LIKE ? ESCAPE '\\' OR LOWER(display_name) LIKE ? ESCAPE '\\')
               ORDER BY display_name ASC
               LIMIT ?`
            )
            .all(
              currentUserId,
              `%${escapeSqlLike(trimmed.toLowerCase())}%`,
              `%${escapeSqlLike(trimmed.toLowerCase())}%`,
              safeLimit
            ) as Array<{
            id: string;
            username: string;
            display_name: string;
            avatar_attachment_id: string | null;
            last_seen_at: number | null;
          }>);

    return rows.map((r) => ({
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      avatarAttachmentId: r.avatar_attachment_id,
      isOnline: this.presenceService.isOnline(r.id),
      lastSeenAt: r.last_seen_at,
    }));
  }

  public updateDisplayName(userId: string, displayName: string): void {
    const now = Date.now();
    this.db
      .prepare('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ? AND is_system = 0')
      .run(displayName.trim(), now, userId);
  }

  private assertGroupAdmin(conversationId: string, actorUserId: string): void {
    const row = this.db
      .prepare(
        `SELECT c.type, cm.role
         FROM conversations c
         JOIN conversation_members cm ON cm.conversation_id = c.id
         WHERE c.id = ? AND cm.user_id = ?`
      )
      .get(conversationId, actorUserId) as { type: string; role: 'admin' | 'member' } | undefined;

    if (!row) {
      throw new AppError(403, 'Bạn không phải thành viên của nhóm này', 'FORBIDDEN');
    }
    if (row.type !== 'group') {
      throw new AppError(400, 'Thao tác này chỉ áp dụng cho hội thoại nhóm', 'NOT_A_GROUP');
    }
    if (row.role !== 'admin') {
      throw new AppError(
        403,
        'Chỉ quản trị viên nhóm mới có quyền thực hiện thao tác này',
        'ADMIN_REQUIRED'
      );
    }
  }

  public createGroupConversation(
    creatorId: string,
    name: string,
    memberIds: string[]
  ): ConversationDTO {
    const trimmedName = name.trim();
    const uniqueOtherIds = Array.from(new Set(memberIds.filter((id) => id !== creatorId)));
    if (uniqueOtherIds.length === 0) {
      throw new AppError(
        400,
        'Nhóm phải có ít nhất 1 thành viên khác ngoài bạn',
        'GROUP_NEEDS_MEMBERS'
      );
    }
    if (uniqueOtherIds.length > 49) {
      throw new AppError(400, 'Nhóm tối đa 50 thành viên', 'GROUP_TOO_LARGE');
    }

    const placeholders = uniqueOtherIds.map(() => '?').join(', ');
    const validUsers = this.db
      .prepare(
        `SELECT id FROM users WHERE is_system = 0 AND id IN (${placeholders})`
      )
      .all(...uniqueOtherIds) as Array<{ id: string }>;

    if (validUsers.length !== uniqueOtherIds.length) {
      throw new AppError(400, 'Có thành viên không tồn tại hoặc không hợp lệ', 'INVALID_MEMBER');
    }

    const conversationId = crypto.randomUUID();
    const now = Date.now();

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO conversations (
            id, type, name, direct_key, created_by, last_message_at, created_at, updated_at
          ) VALUES (?, 'group', ?, NULL, ?, ?, ?, ?)`
        )
        .run(conversationId, trimmedName, creatorId, now, now, now);

      const addMember = this.db.prepare(
        `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_message_id)
         VALUES (?, ?, ?, ?, NULL)`
      );
      addMember.run(conversationId, creatorId, 'admin', now);
      for (const uid of uniqueOtherIds) {
        addMember.run(conversationId, uid, 'member', now);
      }
    });

    tx();
    return this.getConversationForUser(conversationId, creatorId);
  }

  public renameGroupConversation(
    conversationId: string,
    actorUserId: string,
    newName: string
  ): ConversationDTO {
    this.assertGroupAdmin(conversationId, actorUserId);
    const now = Date.now();
    this.db
      .prepare('UPDATE conversations SET name = ?, updated_at = ? WHERE id = ?')
      .run(newName.trim(), now, conversationId);
    return this.getConversationForUser(conversationId, actorUserId);
  }

  public addGroupMembers(
    conversationId: string,
    actorUserId: string,
    userIds: string[]
  ): { conversation: ConversationDTO; addedUserIds: string[] } {
    this.assertGroupAdmin(conversationId, actorUserId);

    const uniqueIds = Array.from(new Set(userIds));
    if (uniqueIds.length === 0) {
      throw new AppError(400, 'Vui lòng chọn ít nhất một người dùng để thêm', 'EMPTY_MEMBERS');
    }

    const existingRows = this.db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(conversationId) as Array<{ user_id: string }>;
    const existingSet = new Set(existingRows.map((r) => r.user_id));

    const toAdd = uniqueIds.filter((id) => !existingSet.has(id));
    if (toAdd.length === 0) {
      return {
        conversation: this.getConversationForUser(conversationId, actorUserId),
        addedUserIds: [],
      };
    }

    if (existingSet.size + toAdd.length > 50) {
      throw new AppError(400, 'Nhóm tối đa 50 thành viên', 'GROUP_TOO_LARGE');
    }

    const placeholders = toAdd.map(() => '?').join(', ');
    const validUsers = this.db
      .prepare(`SELECT id FROM users WHERE is_system = 0 AND id IN (${placeholders})`)
      .all(...toAdd) as Array<{ id: string }>;

    if (validUsers.length !== toAdd.length) {
      throw new AppError(400, 'Có người dùng không tồn tại hoặc không hợp lệ', 'INVALID_MEMBER');
    }

    const now = Date.now();
    const tx = this.db.transaction(() => {
      const stmt = this.db.prepare(
        `INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_message_id)
         VALUES (?, ?, 'member', ?, NULL)`
      );
      for (const uid of toAdd) {
        stmt.run(conversationId, uid, now);
      }
      this.db
        .prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
        .run(now, conversationId);
    });

    tx();
    return {
      conversation: this.getConversationForUser(conversationId, actorUserId),
      addedUserIds: toAdd,
    };
  }

  public removeGroupMember(
    conversationId: string,
    actorUserId: string,
    targetUserId: string
  ): { remainingMemberIds: string[]; conversationDeleted: boolean } {
    const actorRow = this.db
      .prepare(
        `SELECT c.type, cm.role
         FROM conversations c
         JOIN conversation_members cm ON cm.conversation_id = c.id
         WHERE c.id = ? AND cm.user_id = ?`
      )
      .get(conversationId, actorUserId) as { type: string; role: 'admin' | 'member' } | undefined;

    if (!actorRow) {
      throw new AppError(403, 'Bạn không phải thành viên của nhóm này', 'FORBIDDEN');
    }
    if (actorRow.type !== 'group') {
      throw new AppError(400, 'Thao tác này chỉ áp dụng cho hội thoại nhóm', 'NOT_A_GROUP');
    }

    const isSelf = actorUserId === targetUserId;
    if (!isSelf && actorRow.role !== 'admin') {
      throw new AppError(
        403,
        'Chỉ quản trị viên nhóm mới có quyền xóa thành viên khác',
        'ADMIN_REQUIRED'
      );
    }

    const targetRow = this.db
      .prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(conversationId, targetUserId) as { role: 'admin' | 'member' } | undefined;

    if (!targetRow) {
      throw new AppError(404, 'Người dùng này không ở trong nhóm', 'MEMBER_NOT_FOUND');
    }

    let remainingMemberIds: string[] = [];
    let conversationDeleted = false;
    const now = Date.now();

    const tx = this.db.transaction(() => {
      this.db
        .prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
        .run(conversationId, targetUserId);

      const remaining = this.db
        .prepare(
          `SELECT user_id, role FROM conversation_members
           WHERE conversation_id = ? ORDER BY joined_at ASC`
        )
        .all(conversationId) as Array<{ user_id: string; role: 'admin' | 'member' }>;

      remainingMemberIds = remaining.map((r) => r.user_id);

      if (remaining.length === 0) {
        this.db.prepare('DELETE FROM conversations WHERE id = ?').run(conversationId);
        conversationDeleted = true;
        return;
      }

      // Ensure at least one admin remains if an admin left
      if (!remaining.some((r) => r.role === 'admin')) {
        const nextAdmin = remaining[0]!;
        this.db
          .prepare(
            `UPDATE conversation_members SET role = 'admin'
             WHERE conversation_id = ? AND user_id = ?`
          )
          .run(conversationId, nextAdmin.user_id);
      }

      this.db
        .prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
        .run(now, conversationId);
    });

    tx();
    return { remainingMemberIds, conversationDeleted };
  }
}
