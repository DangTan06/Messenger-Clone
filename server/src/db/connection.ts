import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export function createDatabaseConnection(databasePath: string): Database.Database {
  if (databasePath !== ':memory:') {
    const dir = path.dirname(databasePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const db = new Database(databasePath);

  // Required SQLite PRAGMAs
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('secure_delete = ON');

  // Best-effort owner-only permissions on POSIX
  if (databasePath !== ':memory:' && process.platform !== 'win32') {
    try {
      fs.chmodSync(databasePath, 0o600);
    } catch {
      // Ignore chmod failures on unsupported filesystems
    }
  }

  return db;
}

export function ensureUploadsDirectory(uploadsDir: string): void {
  fs.mkdirSync(uploadsDir, { recursive: true, mode: 0o700 });
}

export function walCheckpoint(db: Database.Database): void {
  db.pragma('wal_checkpoint(TRUNCATE)');
}
