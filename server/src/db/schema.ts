import type Database from 'better-sqlite3';

export const AI_ASSISTANT_USER_ID = '00000000-0000-4000-8000-000000000001';
export const AI_ASSISTANT_USERNAME = 'ai-assistant';
export const AI_ASSISTANT_DISPLAY_NAME = 'AI Assistant';

export function initializeSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      password_hash TEXT,
      avatar_attachment_id TEXT,
      is_system INTEGER NOT NULL DEFAULT 0,
      last_seen_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      token_family_id TEXT NOT NULL,
      revoked_at INTEGER,
      replaced_by_session_id TEXT,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN ('direct', 'group', 'ai')),
      name TEXT,
      direct_key TEXT UNIQUE,
      created_by TEXT NOT NULL,
      last_message_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS conversation_members (
      conversation_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
      joined_at INTEGER NOT NULL,
      last_read_message_id TEXT,
      PRIMARY KEY (conversation_id, user_id),
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      client_message_id TEXT,
      type TEXT NOT NULL CHECK (type IN ('text', 'image', 'file', 'ai')),
      content_ciphertext BLOB,
      content_iv BLOB,
      content_auth_tag BLOB,
      encryption_key_id TEXT,
      encryption_version INTEGER,
      reply_to_message_id TEXT,
      is_recalled INTEGER NOT NULL DEFAULT 0,
      recalled_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (reply_to_message_id) REFERENCES messages(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS message_receipts (
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      delivered_at INTEGER,
      read_at INTEGER,
      PRIMARY KEY (message_id, user_id),
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS reactions (
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      emoji TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (message_id, user_id, emoji),
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      message_id TEXT,
      conversation_id TEXT,
      uploader_id TEXT NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose IN ('message_file', 'avatar')),
      storage_name TEXT UNIQUE NOT NULL,
      original_name_ciphertext BLOB NOT NULL,
      original_name_iv BLOB NOT NULL,
      original_name_auth_tag BLOB NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      file_iv BLOB NOT NULL,
      file_auth_tag BLOB NOT NULL,
      encryption_key_id TEXT NOT NULL,
      encryption_version INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (uploader_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_messages_conv_created
      ON messages(conversation_id, created_at DESC);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_id
      ON messages(conversation_id, sender_id, client_message_id)
      WHERE client_message_id IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_sessions_user
      ON sessions(user_id);

    CREATE INDEX IF NOT EXISTS idx_conversation_members_user
      ON conversation_members(user_id);

    CREATE INDEX IF NOT EXISTS idx_attachments_message
      ON attachments(message_id);

    CREATE INDEX IF NOT EXISTS idx_attachments_conv
      ON attachments(conversation_id);
  `);

  seedAiAssistantUser(db);
}

function seedAiAssistantUser(db: Database.Database): void {
  const now = Date.now();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO users (
      id, username, display_name, password_hash, avatar_attachment_id,
      is_system, last_seen_at, created_at, updated_at
    ) VALUES (?, ?, ?, NULL, NULL, 1, ?, ?, ?)
  `);
  stmt.run(
    AI_ASSISTANT_USER_ID,
    AI_ASSISTANT_USERNAME,
    AI_ASSISTANT_DISPLAY_NAME,
    now,
    now,
    now
  );
}
