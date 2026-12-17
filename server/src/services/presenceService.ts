import type Database from 'better-sqlite3';

export const MAX_SOCKETS_PER_USER = 5;

export class PresenceService {
  private readonly db: Database.Database;
  private readonly userSockets = new Map<string, Set<string>>();
  private readonly maxSocketsPerUser: number;

  constructor(db: Database.Database, maxSocketsPerUser = MAX_SOCKETS_PER_USER) {
    this.db = db;
    this.maxSocketsPerUser = maxSocketsPerUser;
  }

  public isOnline(userId: string): boolean {
    const sockets = this.userSockets.get(userId);
    return Boolean(sockets && sockets.size > 0);
  }

  public getConnectionCount(userId: string): number {
    return this.userSockets.get(userId)?.size ?? 0;
  }

  public addConnection(
    userId: string,
    socketId: string
  ): { allowed: boolean; becameOnline: boolean } {
    let sockets = this.userSockets.get(userId);
    if (sockets && sockets.size >= this.maxSocketsPerUser) {
      return { allowed: false, becameOnline: false };
    }

    const wasOnline = Boolean(sockets && sockets.size > 0);
    if (!sockets) {
      sockets = new Set<string>();
      this.userSockets.set(userId, sockets);
    }
    sockets.add(socketId);

    const now = Date.now();
    this.db
      .prepare('UPDATE users SET last_seen_at = ?, updated_at = ? WHERE id = ?')
      .run(now, now, userId);

    return { allowed: true, becameOnline: !wasOnline };
  }

  public removeConnection(
    userId: string,
    socketId: string
  ): { becameOffline: boolean; lastSeenAt: number | null } {
    const sockets = this.userSockets.get(userId);
    if (!sockets) {
      return { becameOffline: false, lastSeenAt: null };
    }

    sockets.delete(socketId);
    if (sockets.size > 0) {
      return { becameOffline: false, lastSeenAt: null };
    }

    this.userSockets.delete(userId);
    const now = Date.now();
    this.db
      .prepare('UPDATE users SET last_seen_at = ?, updated_at = ? WHERE id = ?')
      .run(now, now, userId);

    return { becameOffline: true, lastSeenAt: now };
  }
}
