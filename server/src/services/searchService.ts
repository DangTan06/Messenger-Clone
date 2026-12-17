import type Database from 'better-sqlite3';
import { AppError } from '../middleware/errorHandler.js';
import type { MessageService } from './messageService.js';

export interface MessageSearchHitDTO {
  messageId: string;
  conversationId: string;
  conversationType: 'direct' | 'group' | 'ai';
  conversationName: string | null;
  senderId: string;
  senderDisplayName: string;
  content: string;
  createdAt: number;
}

export interface MessageSearchResult {
  results: MessageSearchHitDTO[];
  hasMore: boolean;
  offset: number;
  limit: number;
}

interface SearchCandidateRow {
  id: string;
  conversation_id: string;
  conversation_type: 'direct' | 'group' | 'ai';
  conversation_name: string | null;
  sender_id: string;
  sender_display_name: string;
  content_ciphertext: Buffer | null;
  content_iv: Buffer | null;
  content_auth_tag: Buffer | null;
  encryption_version: number | null;
  is_recalled: number;
  created_at: number;
}

const MAX_CANDIDATES_SCANNED = 2000;

function stripVietnameseDiacritics(input: string): string {
  return input
    .normalize('NFC')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase();
}

export class SearchService {
  private readonly db: Database.Database;
  private readonly messageService: MessageService;

  constructor(db: Database.Database, messageService: MessageService) {
    this.db = db;
    this.messageService = messageService;
  }

  /**
   * Searches messages strictly inside conversations the user is a member of.
   * Never uses LIKE/FTS on ciphertext and never builds a plaintext index;
   * decrypts bounded batches in RAM, filters, paginates, and never logs keywords.
   */
  public searchMessagesForUser(
    userId: string,
    query: string,
    options: { conversationId?: string; limit?: number; offset?: number } = {}
  ): MessageSearchResult {
    const trimmed = query.trim();
    if (trimmed.length === 0 || trimmed.length > 100) {
      throw new AppError(400, 'Từ khóa tìm kiếm phải từ 1 đến 100 ký tự', 'INVALID_SEARCH_QUERY');
    }

    const limit = Math.min(Math.max(options.limit ?? 20, 1), 30);
    const offset = Math.min(Math.max(options.offset ?? 0, 0), 500);

    let allowedConvIds: string[];
    if (options.conversationId) {
      this.messageService.assertConversationMember(options.conversationId, userId);
      allowedConvIds = [options.conversationId];
    } else {
      const convRows = this.db
        .prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?')
        .all(userId) as Array<{ conversation_id: string }>;
      allowedConvIds = convRows.map((r) => r.conversation_id);
    }

    if (allowedConvIds.length === 0) {
      return { results: [], hasMore: false, offset, limit };
    }

    const placeholders = allowedConvIds.map(() => '?').join(', ');
    const candidates = this.db
      .prepare(
        `SELECT m.id, m.conversation_id, c.type AS conversation_type, c.name AS conversation_name,
                m.sender_id, u.display_name AS sender_display_name,
                m.content_ciphertext, m.content_iv, m.content_auth_tag,
                m.encryption_version, m.is_recalled, m.created_at
         FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         JOIN users u ON u.id = m.sender_id
         WHERE m.conversation_id IN (${placeholders})
           AND m.is_recalled = 0
           AND m.content_ciphertext IS NOT NULL
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT ?`
      )
      .all(...allowedConvIds, MAX_CANDIDATES_SCANNED) as SearchCandidateRow[];

    const normalizedQuery = trimmed.normalize('NFC').toLowerCase();
    const unaccentedQuery = stripVietnameseDiacritics(trimmed);

    // Preload direct peer display names so direct chats show the right conversation title
    const directConvIds = Array.from(
      new Set(
        candidates
          .filter((c) => c.conversation_type === 'direct')
          .map((c) => c.conversation_id)
      )
    );
    const directPeerNameMap = new Map<string, string>();
    if (directConvIds.length > 0) {
      const dpPlaceholders = directConvIds.map(() => '?').join(', ');
      const peerRows = this.db
        .prepare(
          `SELECT cm.conversation_id, u.display_name
           FROM conversation_members cm
           JOIN users u ON u.id = cm.user_id
           WHERE cm.conversation_id IN (${dpPlaceholders}) AND cm.user_id != ?`
        )
        .all(...directConvIds, userId) as Array<{ conversation_id: string; display_name: string }>;
      for (const p of peerRows) {
        directPeerNameMap.set(p.conversation_id, p.display_name);
      }
    }

    const matched: MessageSearchHitDTO[] = [];
    const needed = offset + limit + 1;

    for (const row of candidates) {
      let plaintext: string | null;
      try {
        plaintext = this.messageService.decryptRowContent(row);
      } catch {
        continue;
      }
      if (!plaintext) continue;

      const lowerText = plaintext.normalize('NFC').toLowerCase();
      const unaccentedText = stripVietnameseDiacritics(plaintext);
      if (lowerText.includes(normalizedQuery) || unaccentedText.includes(unaccentedQuery)) {
        const displayConvName =
          row.conversation_type === 'direct'
            ? (directPeerNameMap.get(row.conversation_id) ?? 'Trò chuyện 1-1')
            : row.conversation_name;

        matched.push({
          messageId: row.id,
          conversationId: row.conversation_id,
          conversationType: row.conversation_type,
          conversationName: displayConvName,
          senderId: row.sender_id,
          senderDisplayName: row.sender_display_name,
          content: plaintext,
          createdAt: row.created_at,
        });

        if (matched.length >= needed) {
          break;
        }
      }
    }

    const page = matched.slice(offset, offset + limit);
    const hasMore = matched.length > offset + limit;

    return {
      results: page,
      hasMore,
      offset,
      limit,
    };
  }
}
