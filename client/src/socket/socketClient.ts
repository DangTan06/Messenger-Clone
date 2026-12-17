import { io, type Socket } from 'socket.io-client';
import { API_BASE_URL } from '../api/http';
import { useAuthStore } from '../stores/authStore';
import type { MessageDTO, MessageReactionDTO } from '../types/chat';

export const SOCKET_EVENTS = {
  MESSAGE_SEND: 'message:send',
  MESSAGE_NEW: 'message:new',
  MESSAGE_READ: 'message:read',
  MESSAGE_UPDATE: 'message:update',
  TYPING_START: 'typing:start',
  TYPING_STOP: 'typing:stop',
  PRESENCE_UPDATE: 'presence:update',
  AI_CHUNK: 'ai:chunk',
  AI_DONE: 'ai:done',
  AI_ERROR: 'ai:error',
} as const;

export type SocketConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export interface MessageUpdateEventPayload {
  conversationId: string;
  kind: 'delivered' | 'reactions' | 'recall' | 'conversation_updated' | 'conversation_removed';
  messageIds?: string[];
  messageId?: string;
  userId?: string;
  reactions?: MessageReactionDTO[];
  recalledAt?: number;
}

export interface SocketCallbacks {
  onStatusChange: (status: SocketConnectionStatus) => void;
  onMessageNew: (message: MessageDTO) => void;
  onMessageUpdate: (payload: MessageUpdateEventPayload) => void;
  onMessageRead: (payload: {
    conversationId: string;
    userId: string;
    messageIds: string[];
    lastReadMessageId: string | null;
    readAt: number;
  }) => void;
  onPresenceUpdate: (payload: {
    userId: string;
    isOnline: boolean;
    lastSeenAt: number | null;
  }) => void;
  onTypingStart: (payload: {
    conversationId: string;
    userId: string;
    displayName: string;
  }) => void;
  onTypingStop: (payload: { conversationId: string; userId: string }) => void;
  onAiChunk: (payload: {
    conversationId: string;
    streamId: string;
    chunk: string;
    accumulated: string;
    isFirst?: boolean;
  }) => void;
  onAiDone: (payload: {
    conversationId: string;
    streamId: string;
    messageId: string;
    message: MessageDTO;
    content: string;
    intent: string;
    confidence: number;
    fallback: boolean;
    suggestions: string[];
  }) => void;
  onAiError: (payload: { conversationId: string; error: string }) => void;
}

class SocketManager {
  private socket: Socket | null = null;
  private callbacks: SocketCallbacks | null = null;
  private refreshingAuth = false;

  public connect(callbacks: SocketCallbacks): void {
    this.callbacks = callbacks;
    const token = useAuthStore.getState().accessToken;
    if (!token) {
      callbacks.onStatusChange('disconnected');
      return;
    }

    if (this.socket) {
      this.socket.auth = { token };
      if (!this.socket.connected) {
        callbacks.onStatusChange('connecting');
        this.socket.connect();
      }
      return;
    }

    callbacks.onStatusChange('connecting');

    const socket = io(API_BASE_URL, {
      withCredentials: true,
      transports: ['websocket', 'polling'],
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 8000,
      auth: { token },
    });

    socket.on('connect', () => {
      this.callbacks?.onStatusChange('connected');
    });

    socket.on('disconnect', (reason) => {
      if (reason === 'io client disconnect') {
        this.callbacks?.onStatusChange('disconnected');
        return;
      }
      this.callbacks?.onStatusChange('reconnecting');
      if (reason === 'io server disconnect') {
        void this.refreshAndReconnect();
      }
    });

    socket.io.on('reconnect_attempt', () => {
      const latestToken = useAuthStore.getState().accessToken;
      if (latestToken) {
        socket.auth = { token: latestToken };
      }
      this.callbacks?.onStatusChange('reconnecting');
    });

    socket.on('connect_error', (err) => {
      if (err.message === 'UNAUTHORIZED' || err.message === 'TOKEN_EXPIRED') {
        void this.refreshAndReconnect();
      } else {
        this.callbacks?.onStatusChange('reconnecting');
      }
    });

    socket.on(SOCKET_EVENTS.MESSAGE_NEW, (payload: { message?: MessageDTO }) => {
      if (payload?.message) {
        this.callbacks?.onMessageNew(payload.message);
      }
    });

    socket.on(SOCKET_EVENTS.MESSAGE_UPDATE, (payload: MessageUpdateEventPayload) => {
      if (payload?.conversationId) {
        this.callbacks?.onMessageUpdate(payload);
      }
    });

    socket.on(
      SOCKET_EVENTS.MESSAGE_READ,
      (payload: {
        conversationId: string;
        userId: string;
        messageIds: string[];
        lastReadMessageId: string | null;
        readAt: number;
      }) => {
        if (payload?.conversationId) {
          this.callbacks?.onMessageRead(payload);
        }
      }
    );

    socket.on(
      SOCKET_EVENTS.PRESENCE_UPDATE,
      (payload: { userId: string; isOnline: boolean; lastSeenAt: number | null }) => {
        if (payload?.userId) {
          this.callbacks?.onPresenceUpdate(payload);
        }
      }
    );

    socket.on(
      SOCKET_EVENTS.TYPING_START,
      (payload: { conversationId: string; userId: string; displayName: string }) => {
        if (payload?.conversationId && payload?.userId) {
          this.callbacks?.onTypingStart(payload);
        }
      }
    );

    socket.on(
      SOCKET_EVENTS.TYPING_STOP,
      (payload: { conversationId: string; userId: string }) => {
        if (payload?.conversationId && payload?.userId) {
          this.callbacks?.onTypingStop(payload);
        }
      }
    );

    socket.on(
      SOCKET_EVENTS.AI_CHUNK,
      (payload: {
        conversationId: string;
        streamId: string;
        chunk: string;
        accumulated: string;
        isFirst?: boolean;
      }) => {
        if (payload?.conversationId && typeof payload.accumulated === 'string') {
          this.callbacks?.onAiChunk(payload);
        }
      }
    );

    socket.on(
      SOCKET_EVENTS.AI_DONE,
      (payload: {
        conversationId: string;
        streamId: string;
        messageId: string;
        message: MessageDTO;
        content: string;
        intent: string;
        confidence: number;
        fallback: boolean;
        suggestions: string[];
      }) => {
        if (payload?.conversationId && payload.message) {
          this.callbacks?.onAiDone(payload);
        }
      }
    );

    socket.on(SOCKET_EVENTS.AI_ERROR, (payload: { conversationId: string; error: string }) => {
      if (payload?.conversationId && payload.error) {
        this.callbacks?.onAiError(payload);
      }
    });

    this.socket = socket;
  }

  private async refreshAndReconnect(): Promise<void> {
    if (this.refreshingAuth || !this.socket) return;
    this.refreshingAuth = true;
    try {
      this.callbacks?.onStatusChange('reconnecting');
      const nextToken = await useAuthStore.getState().refreshSession();
      if (nextToken && this.socket) {
        this.socket.auth = { token: nextToken };
        this.socket.connect();
      } else {
        this.disconnect();
      }
    } finally {
      this.refreshingAuth = false;
    }
  }

  public disconnect(): void {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
    this.callbacks?.onStatusChange('disconnected');
    this.callbacks = null;
  }

  public emitWithAck<T>(event: string, payload: Record<string, unknown>): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.socket || !this.socket.connected) {
        reject(new Error('Chưa kết nối tới máy chủ realtime.'));
        return;
      }
      this.socket.timeout(5000).emit(event, payload, (err: Error | null, response: T) => {
        if (err) {
          reject(new Error('Hết thời gian chờ phản hồi từ máy chủ.'));
          return;
        }
        resolve(response);
      });
    });
  }

  public emit(event: string, payload: Record<string, unknown>): void {
    if (this.socket?.connected) {
      this.socket.emit(event, payload);
    }
  }
}

export const socketManager = new SocketManager();
