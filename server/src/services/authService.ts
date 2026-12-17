import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import type Database from 'better-sqlite3';
import type { AppConfig } from '../config/env.js';
import { generateOpaqueToken, sha256Hex } from '../crypto/cryptoService.js';
import { AI_ASSISTANT_DISPLAY_NAME, AI_ASSISTANT_USER_ID } from '../db/schema.js';
import { AppError } from '../middleware/errorHandler.js';

export const BCRYPT_COST = 12;
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes
export const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const REFRESH_COOKIE_NAME = 'messenger_refresh_token';

// Valid bcrypt cost-12 hash used when username does not exist to prevent timing enumeration.
const DUMMY_PASSWORD_HASH =
  '$2b$12$C6UzMDM.H6dfI/f/IKcEeO7H4e7M8eJ2k9mL2Q4x9uV6p3R7s8t9u';

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  avatarAttachmentId: string | null;
  lastSeenAt: number | null;
  createdAt: number;
}

export interface AuthTokenBundle {
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  user: PublicUser;
}

export interface AccessTokenPayload {
  sub: string;
  username: string;
  tokenType: 'access';
  iat?: number;
  exp?: number;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string | null;
  avatar_attachment_id: string | null;
  is_system: number;
  last_seen_at: number | null;
  created_at: number;
}

interface SessionRow {
  id: string;
  user_id: string;
  token_hash: string;
  token_family_id: string;
  revoked_at: number | null;
  replaced_by_session_id: string | null;
  expires_at: number;
}

function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatarAttachmentId: row.avatar_attachment_id,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
  };
}

export class AuthService {
  private readonly db: Database.Database;
  private readonly config: AppConfig;

  constructor(db: Database.Database, config: AppConfig) {
    this.db = db;
    this.config = config;
  }

  public signAccessToken(user: { id: string; username: string }): string {
    const payload: AccessTokenPayload = {
      sub: user.id,
      username: user.username,
      tokenType: 'access',
    };
    return jwt.sign(payload, this.config.jwtAccessSecret, {
      algorithm: 'HS256',
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    });
  }

  public verifyAccessToken(token: string): AccessTokenPayload {
    try {
      const decoded = jwt.verify(token, this.config.jwtAccessSecret, {
        algorithms: ['HS256'],
      }) as Partial<AccessTokenPayload>;

      if (
        !decoded ||
        typeof decoded.sub !== 'string' ||
        typeof decoded.username !== 'string' ||
        decoded.tokenType !== 'access'
      ) {
        throw new AppError(401, 'Phiên đăng nhập không hợp lệ', 'INVALID_TOKEN');
      }

      return decoded as AccessTokenPayload;
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      throw new AppError(401, 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ', 'INVALID_TOKEN');
    }
  }

  public getPublicUserById(userId: string): PublicUser | null {
    const row = this.db
      .prepare(
        `SELECT id, username, display_name, password_hash, avatar_attachment_id, is_system, last_seen_at, created_at
         FROM users WHERE id = ? AND is_system = 0`
      )
      .get(userId) as UserRow | undefined;

    return row ? toPublicUser(row) : null;
  }

  private createSession(
    userId: string,
    tokenFamilyId: string = crypto.randomUUID()
  ): { sessionId: string; refreshToken: string } {
    const sessionId = crypto.randomUUID();
    const refreshToken = generateOpaqueToken(32);
    const tokenHash = sha256Hex(refreshToken);
    const now = Date.now();
    const expiresAt = now + REFRESH_TOKEN_TTL_MS;

    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, token_family_id, revoked_at, replaced_by_session_id, expires_at, created_at)
         VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)`
      )
      .run(sessionId, userId, tokenHash, tokenFamilyId, expiresAt, now);

    return { sessionId, refreshToken };
  }

  public async register(input: {
    username: string;
    displayName: string;
    password: string;
  }): Promise<AuthTokenBundle> {
    const normalizedUsername = input.username.trim().toLowerCase();
    const trimmedDisplayName = input.displayName.trim();

    const existing = this.db
      .prepare('SELECT id FROM users WHERE username = ?')
      .get(normalizedUsername) as { id: string } | undefined;

    if (existing) {
      throw new AppError(409, 'Tên đăng nhập đã được sử dụng', 'USERNAME_TAKEN');
    }

    const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
    const userId = crypto.randomUUID();
    const aiConversationId = crypto.randomUUID();
    const now = Date.now();

    let refreshToken = '';

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO users (
            id, username, display_name, password_hash, avatar_attachment_id,
            is_system, last_seen_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, NULL, 0, ?, ?, ?)`
        )
        .run(userId, normalizedUsername, trimmedDisplayName, passwordHash, now, now, now);

      // Auto-create fixed "AI Assistant" conversation (type = 'ai') for the new user
      this.db
        .prepare(
          `INSERT INTO conversations (
            id, type, name, direct_key, created_by, last_message_at, created_at, updated_at
          ) VALUES (?, 'ai', ?, NULL, ?, ?, ?, ?)`
        )
        .run(aiConversationId, AI_ASSISTANT_DISPLAY_NAME, userId, now, now, now);

      const addMemberStmt = this.db.prepare(
        `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_message_id)
         VALUES (?, ?, 'member', ?, NULL)`
      );
      addMemberStmt.run(aiConversationId, userId, now);
      addMemberStmt.run(aiConversationId, AI_ASSISTANT_USER_ID, now);

      const session = this.createSession(userId);
      refreshToken = session.refreshToken;
    });

    try {
      tx();
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed: users.username')) {
        throw new AppError(409, 'Tên đăng nhập đã được sử dụng', 'USERNAME_TAKEN');
      }
      throw err;
    }

    const user: PublicUser = {
      id: userId,
      username: normalizedUsername,
      displayName: trimmedDisplayName,
      avatarAttachmentId: null,
      lastSeenAt: now,
      createdAt: now,
    };

    const accessToken = this.signAccessToken({ id: user.id, username: user.username });

    return {
      accessToken,
      accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
      refreshToken,
      user,
    };
  }

  public async login(input: { username: string; password: string }): Promise<AuthTokenBundle> {
    const normalizedUsername = input.username.trim().toLowerCase();

    const row = this.db
      .prepare(
        `SELECT id, username, display_name, password_hash, avatar_attachment_id, is_system, last_seen_at, created_at
         FROM users WHERE username = ?`
      )
      .get(normalizedUsername) as UserRow | undefined;

    const hashToCompare =
      row && row.is_system === 0 && row.password_hash ? row.password_hash : DUMMY_PASSWORD_HASH;
    const isPasswordValid = await bcrypt.compare(input.password, hashToCompare);

    if (!row || row.is_system !== 0 || !row.password_hash || !isPasswordValid) {
      // Generic message: never reveal whether the username exists
      throw new AppError(401, 'Sai tài khoản hoặc mật khẩu', 'INVALID_CREDENTIALS');
    }

    const now = Date.now();
    this.db.prepare('UPDATE users SET last_seen_at = ?, updated_at = ? WHERE id = ?').run(now, now, row.id);

    const { refreshToken } = this.createSession(row.id);
    const user = toPublicUser({ ...row, last_seen_at: now });
    const accessToken = this.signAccessToken({ id: user.id, username: user.username });

    return {
      accessToken,
      accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
      refreshToken,
      user,
    };
  }

  public rotateRefreshToken(rawRefreshToken: string): AuthTokenBundle {
    const tokenHash = sha256Hex(rawRefreshToken);
    const now = Date.now();

    const session = this.db
      .prepare(
        `SELECT id, user_id, token_hash, token_family_id, revoked_at, replaced_by_session_id, expires_at
         FROM sessions WHERE token_hash = ?`
      )
      .get(tokenHash) as SessionRow | undefined;

    if (!session) {
      throw new AppError(401, 'Phiên đăng nhập không hợp lệ', 'INVALID_REFRESH_TOKEN');
    }

    // Reuse detection: if an already-revoked or already-rotated refresh token is presented,
    // revoke ALL sessions belonging to this user immediately.
    if (session.revoked_at !== null || session.replaced_by_session_id !== null) {
      this.revokeAllUserSessions(session.user_id);
      throw new AppError(
        401,
        'Phát hiện phiên đăng nhập bất thường. Toàn bộ phiên đã bị thu hồi, vui lòng đăng nhập lại.',
        'REFRESH_TOKEN_REUSE'
      );
    }

    if (session.expires_at <= now) {
      this.db
        .prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
        .run(now, session.id);
      throw new AppError(401, 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại', 'REFRESH_TOKEN_EXPIRED');
    }

    const user = this.getPublicUserById(session.user_id);
    if (!user) {
      this.revokeAllUserSessions(session.user_id);
      throw new AppError(401, 'Tài khoản không còn tồn tại', 'USER_NOT_FOUND');
    }

    let nextRefreshToken = '';
    const rotateTx = this.db.transaction(() => {
      const nextSession = this.createSession(session.user_id, session.token_family_id);
      const result = this.db
        .prepare(
          `UPDATE sessions
           SET revoked_at = ?, replaced_by_session_id = ?
           WHERE id = ? AND revoked_at IS NULL AND replaced_by_session_id IS NULL`
        )
        .run(now, nextSession.sessionId, session.id);

      if (result.changes !== 1) {
        // Concurrent reuse detected
        this.revokeAllUserSessions(session.user_id);
        throw new AppError(
          401,
          'Phát hiện phiên đăng nhập bất thường. Toàn bộ phiên đã bị thu hồi, vui lòng đăng nhập lại.',
          'REFRESH_TOKEN_REUSE'
        );
      }

      nextRefreshToken = nextSession.refreshToken;
    });

    rotateTx();

    const accessToken = this.signAccessToken({ id: user.id, username: user.username });
    return {
      accessToken,
      accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
      refreshToken: nextRefreshToken,
      user,
    };
  }

  public revokeRefreshToken(rawRefreshToken: string | undefined): void {
    if (!rawRefreshToken) {
      return;
    }
    const tokenHash = sha256Hex(rawRefreshToken);
    const now = Date.now();
    this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
      .run(now, tokenHash);
  }

  public revokeAllUserSessions(userId: string): void {
    const now = Date.now();
    this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
      .run(now, userId);
  }
}
