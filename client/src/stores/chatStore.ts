import { create } from 'zustand';
import { apiRequest, ApiError } from '../api/http';
import { clearMediaCache } from '../api/media';
import {
  SOCKET_EVENTS,
  socketManager,
  type MessageUpdateEventPayload,
  type SocketConnectionStatus,
} from '../socket/socketClient';
import type { PublicUser } from '../types/auth';
import type { ClientMessage, ConversationDTO, MessageDTO, MessageReactionDTO } from '../types/chat';
import { useAuthStore } from './authStore';

export interface TypingUser {
  userId: string;
  displayName: string;
}

export interface AiStreamState {
  streamId: string;
  content: string;
}

interface ChatState {
  conversations: ConversationDTO[];
  activeConversationId: string | null;
  messagesByConv: Record<string, ClientMessage[]>;
  hasMoreByConv: Record<string, boolean>;
  typingByConv: Record<string, TypingUser[]>;
  aiStreamByConv: Record<string, AiStreamState | null>;
  aiSuggestionsByConv: Record<string, string[]>;
  aiErrorByConv: Record<string, string | null>;
  loadingConversations: boolean;
  loadingMessagesByConv: Record<string, boolean>;
  loadingOlderByConv: Record<string, boolean>;
  socketStatus: SocketConnectionStatus;
  errorBanner: string | null;

  initRealtime: () => void;
  teardownRealtime: () => void;
  clearError: () => void;
  clearAiError: (conversationId: string) => void;
  setError: (msg: string) => void;

  fetchConversations: () => Promise<void>;
  refreshSingleConversation: (conversationId: string) => Promise<void>;
  selectConversation: (conversationId: string | null) => Promise<void>;
  loadOlderMessages: (conversationId: string) => Promise<void>;
  startDirectConversation: (targetUserId: string) => Promise<ConversationDTO | null>;
  createGroupConversation: (name: string, memberIds: string[]) => Promise<ConversationDTO | null>;
  renameGroupConversation: (conversationId: string, name: string) => Promise<boolean>;
  addGroupMembers: (conversationId: string, userIds: string[]) => Promise<boolean>;
  removeGroupMember: (conversationId: string, userId: string) => Promise<boolean>;

  sendMessage: (
    conversationId: string,
    content: string,
    replyToMessageId?: string | null
  ) => Promise<void>;
  sendAttachmentMessage: (
    conversationId: string,
    input: { content?: string; file: File; replyToMessageId?: string | null }
  ) => Promise<boolean>;
  retryFailedMessage: (conversationId: string, clientMessageId: string) => Promise<void>;
  toggleReaction: (messageId: string, emoji: string) => Promise<void>;
  recallMessage: (messageId: string) => Promise<void>;
  uploadAvatar: (file: File) => Promise<PublicUser | null>;
  markConversationRead: (conversationId: string, messageId?: string) => void;
  emitTypingStart: (conversationId: string) => void;
  emitTypingStop: (conversationId: string) => void;
  reset: () => void;
}

const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearAllTypingTimers(): void {
  for (const t of typingTimers.values()) {
    clearTimeout(t);
  }
  typingTimers.clear();
}

function sortConversations(list: ConversationDTO[]): ConversationDTO[] {
  return [...list].sort((a, b) => {
    const timeA = a.lastMessageAt ?? a.createdAt;
    const timeB = b.lastMessageAt ?? b.createdAt;
    return timeB - timeA;
  });
}

function generateClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `client-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const useChatStore = create<ChatState>((set, get) => ({
  conversations: [],
  activeConversationId: null,
  messagesByConv: {},
  hasMoreByConv: {},
  typingByConv: {},
  aiStreamByConv: {},
  aiSuggestionsByConv: {},
  aiErrorByConv: {},
  loadingConversations: false,
  loadingMessagesByConv: {},
  loadingOlderByConv: {},
  socketStatus: 'disconnected',
  errorBanner: null,

  clearError: () => set({ errorBanner: null }),
  clearAiError: (conversationId: string) =>
    set((state) => ({
      aiErrorByConv: { ...state.aiErrorByConv, [conversationId]: null },
    })),
  setError: (msg: string) => set({ errorBanner: msg }),

  initRealtime: () => {
    socketManager.connect({
      onStatusChange: (status) => {
        set({ socketStatus: status });
        if (status === 'connected') {
          void get().fetchConversations();
        }
      },

      onMessageNew: (incoming: MessageDTO) => {
        const currentUser = useAuthStore.getState().user;
        const convId = incoming.conversationId;
        const isActive = get().activeConversationId === convId;
        const isFromMe = currentUser?.id === incoming.senderId;

        // Clear sender from typing list immediately when their message arrives
        const timerKey = `${convId}:${incoming.senderId}`;
        const existingTimer = typingTimers.get(timerKey);
        if (existingTimer) {
          clearTimeout(existingTimer);
          typingTimers.delete(timerKey);
        }

        set((state) => {
          const existingList = state.messagesByConv[convId] ?? [];
          let replaced = false;
          const nextList: ClientMessage[] = existingList.map((msg) => {
            if (
              msg.id === incoming.id ||
              (incoming.clientMessageId && msg.clientMessageId === incoming.clientMessageId)
            ) {
              replaced = true;
              return { ...incoming };
            }
            return msg;
          });

          if (!replaced) {
            nextList.push({ ...incoming });
            nextList.sort((a, b) => a.createdAt - b.createdAt);
          }

          const hasConv = state.conversations.some((c) => c.id === convId);
          const nextConversations = hasConv
            ? sortConversations(
                state.conversations.map((conv) => {
                  if (conv.id !== convId) return conv;
                  return {
                    ...conv,
                    lastMessageAt: incoming.createdAt,
                    lastMessage: {
                      id: incoming.id,
                      senderId: incoming.senderId,
                      senderDisplayName: incoming.sender.displayName,
                      type: incoming.type,
                      content: incoming.content,
                      isRecalled: incoming.isRecalled,
                      createdAt: incoming.createdAt,
                    },
                    unreadCount:
                      isActive || isFromMe ? conv.unreadCount : conv.unreadCount + 1,
                  };
                })
              )
            : state.conversations;

          const currentTypers = state.typingByConv[convId] ?? [];
          const nextTypers = currentTypers.filter((t) => t.userId !== incoming.senderId);

          return {
            messagesByConv: { ...state.messagesByConv, [convId]: nextList },
            conversations: nextConversations,
            typingByConv:
              nextTypers.length !== currentTypers.length
                ? { ...state.typingByConv, [convId]: nextTypers }
                : state.typingByConv,
          };
        });

        if (!get().conversations.some((c) => c.id === convId)) {
          void get().refreshSingleConversation(convId);
        }

        if (isActive && !isFromMe) {
          get().markConversationRead(convId, incoming.id);
        }
      },

      onMessageUpdate: (payload: MessageUpdateEventPayload) => {
        const { conversationId, kind } = payload;

        if (kind === 'delivered' && payload.messageIds && payload.messageIds.length > 0) {
          const idSet = new Set(payload.messageIds);
          set((state) => {
            const msgs = state.messagesByConv[conversationId];
            if (!msgs) return state;
            return {
              messagesByConv: {
                ...state.messagesByConv,
                [conversationId]: msgs.map((m) =>
                  idSet.has(m.id) && m.status === 'sent' ? { ...m, status: 'delivered' } : m
                ),
              },
            };
          });
          return;
        }

        if (kind === 'reactions' && payload.messageId && payload.reactions) {
          const targetId = payload.messageId;
          const nextReactions: MessageReactionDTO[] = payload.reactions;
          set((state) => {
            const msgs = state.messagesByConv[conversationId];
            if (!msgs) return state;
            return {
              messagesByConv: {
                ...state.messagesByConv,
                [conversationId]: msgs.map((m) =>
                  m.id === targetId ? { ...m, reactions: nextReactions } : m
                ),
              },
            };
          });
          return;
        }

        if (kind === 'recall' && payload.messageId) {
          const targetId = payload.messageId;
          const recalledAt = payload.recalledAt ?? Date.now();
          set((state) => {
            const msgs = state.messagesByConv[conversationId];
            const nextMsgs = msgs
              ? msgs.map((m) => {
                  if (m.id === targetId) {
                    return {
                      ...m,
                      content: null,
                      attachments: [],
                      reactions: [],
                      isRecalled: true,
                      recalledAt,
                    };
                  }
                  if (m.replyTo?.id === targetId) {
                    return {
                      ...m,
                      replyTo: {
                        ...m.replyTo,
                        content: null,
                        isRecalled: true,
                        hasAttachment: false,
                      },
                    };
                  }
                  return m;
                })
              : msgs;

            const nextConvs = state.conversations.map((c) => {
              if (c.id === conversationId && c.lastMessage?.id === targetId) {
                return {
                  ...c,
                  lastMessage: {
                    ...c.lastMessage,
                    content: null,
                    isRecalled: true,
                  },
                };
              }
              return c;
            });

            return {
              conversations: nextConvs,
              messagesByConv: nextMsgs
                ? { ...state.messagesByConv, [conversationId]: nextMsgs }
                : state.messagesByConv,
            };
          });
          return;
        }

        if (kind === 'conversation_updated') {
          void get().refreshSingleConversation(conversationId);
          return;
        }

        if (kind === 'conversation_removed') {
          set((state) => {
            const { [conversationId]: _removedMsgs, ...restMsgs } = state.messagesByConv;
            const nextConvs = state.conversations.filter((c) => c.id !== conversationId);
            return {
              conversations: nextConvs,
              messagesByConv: restMsgs,
              activeConversationId:
                state.activeConversationId === conversationId ? null : state.activeConversationId,
            };
          });
        }
      },

      onMessageRead: ({ conversationId, userId, messageIds }) => {
        const currentUserId = useAuthStore.getState().user?.id;
        const idSet = new Set(messageIds);
        set((state) => {
          const msgs = state.messagesByConv[conversationId];
          const nextMsgs = msgs
            ? msgs.map((m) => (idSet.has(m.id) ? { ...m, status: 'read' as const } : m))
            : msgs;

          const nextConvs =
            userId === currentUserId
              ? state.conversations.map((c) =>
                  c.id === conversationId ? { ...c, unreadCount: 0 } : c
                )
              : state.conversations;

          return {
            conversations: nextConvs,
            messagesByConv: nextMsgs
              ? { ...state.messagesByConv, [conversationId]: nextMsgs }
              : state.messagesByConv,
          };
        });
      },

      onPresenceUpdate: ({ userId, isOnline, lastSeenAt }) => {
        set((state) => ({
          conversations: state.conversations.map((conv) => ({
            ...conv,
            members: conv.members.map((m) =>
              m.id === userId
                ? { ...m, isOnline, lastSeenAt: lastSeenAt ?? m.lastSeenAt }
                : m
            ),
          })),
        }));
      },

      onTypingStart: ({ conversationId, userId, displayName }) => {
        const currentUserId = useAuthStore.getState().user?.id;
        if (userId === currentUserId) return;

        const key = `${conversationId}:${userId}`;
        const prevTimer = typingTimers.get(key);
        if (prevTimer) clearTimeout(prevTimer);

        typingTimers.set(
          key,
          setTimeout(() => {
            typingTimers.delete(key);
            set((state) => ({
              typingByConv: {
                ...state.typingByConv,
                [conversationId]: (state.typingByConv[conversationId] ?? []).filter(
                  (t) => t.userId !== userId
                ),
              },
            }));
          }, 5000)
        );

        set((state) => {
          const current = state.typingByConv[conversationId] ?? [];
          if (current.some((t) => t.userId === userId)) return state;
          return {
            typingByConv: {
              ...state.typingByConv,
              [conversationId]: [...current, { userId, displayName }],
            },
          };
        });
      },

      onTypingStop: ({ conversationId, userId }) => {
        const key = `${conversationId}:${userId}`;
        const prevTimer = typingTimers.get(key);
        if (prevTimer) {
          clearTimeout(prevTimer);
          typingTimers.delete(key);
        }
        set((state) => {
          const current = state.typingByConv[conversationId] ?? [];
          if (!current.some((t) => t.userId === userId)) return state;
          return {
            typingByConv: {
              ...state.typingByConv,
              [conversationId]: current.filter((t) => t.userId !== userId),
            },
          };
        });
      },

      onAiChunk: ({ conversationId, streamId, accumulated }) => {
        set((state) => ({
          aiStreamByConv: {
            ...state.aiStreamByConv,
            [conversationId]: { streamId, content: accumulated },
          },
          aiErrorByConv: {
            ...state.aiErrorByConv,
            [conversationId]: null,
          },
        }));
      },

      onAiDone: ({ conversationId, message, suggestions }) => {
        const isActive = get().activeConversationId === conversationId;
        set((state) => {
          const existing = state.messagesByConv[conversationId] ?? [];
          const hasMsg = existing.some((m) => m.id === message.id);
          const nextMsgs = hasMsg
            ? existing.map((m) => (m.id === message.id ? message : m))
            : [...existing, message].sort((a, b) => a.createdAt - b.createdAt);

          return {
            messagesByConv: {
              ...state.messagesByConv,
              [conversationId]: nextMsgs,
            },
            conversations: sortConversations(
              state.conversations.map((c) =>
                c.id === conversationId
                  ? {
                      ...c,
                      lastMessageAt: message.createdAt,
                      lastMessage: {
                        id: message.id,
                        senderId: message.senderId,
                        senderDisplayName: message.sender.displayName,
                        type: message.type,
                        content: message.content,
                        isRecalled: false,
                        createdAt: message.createdAt,
                      },
                      unreadCount: isActive ? c.unreadCount : c.unreadCount + 1,
                    }
                  : c
              )
            ),
            aiStreamByConv: {
              ...state.aiStreamByConv,
              [conversationId]: null,
            },
            aiSuggestionsByConv: {
              ...state.aiSuggestionsByConv,
              [conversationId]: suggestions ?? [],
            },
            aiErrorByConv: {
              ...state.aiErrorByConv,
              [conversationId]: null,
            },
          };
        });

        if (isActive) {
          get().markConversationRead(conversationId, message.id);
        }
      },

      onAiError: ({ conversationId, error }) => {
        set((state) => ({
          aiStreamByConv: {
            ...state.aiStreamByConv,
            [conversationId]: null,
          },
          aiErrorByConv: {
            ...state.aiErrorByConv,
            [conversationId]: error,
          },
        }));
      },
    });
  },

  teardownRealtime: () => {
    clearAllTypingTimers();
    socketManager.disconnect();
  },

  fetchConversations: async () => {
    const firstLoad = get().conversations.length === 0;
    if (firstLoad) {
      set({ loadingConversations: true });
    }
    try {
      const res = await apiRequest<{ conversations: ConversationDTO[] }>('/api/conversations');
      const sorted = sortConversations(res.conversations);
      set({ conversations: sorted, loadingConversations: false, errorBanner: null });

      const currentActive = get().activeConversationId;
      if (!currentActive && sorted.length > 0 && window.innerWidth >= 768) {
        void get().selectConversation(sorted[0]!.id);
      }
    } catch (err) {
      set({
        loadingConversations: false,
        errorBanner:
          err instanceof ApiError ? err.message : 'Không thể tải danh sách cuộc trò chuyện.',
      });
    }
  },

  refreshSingleConversation: async (conversationId) => {
    try {
      const res = await apiRequest<{ conversation: ConversationDTO }>(
        `/api/conversations/${conversationId}`
      );
      set((state) => {
        const exists = state.conversations.some((c) => c.id === res.conversation.id);
        const list = exists
          ? state.conversations.map((c) => (c.id === res.conversation.id ? res.conversation : c))
          : [res.conversation, ...state.conversations];
        return { conversations: sortConversations(list) };
      });
    } catch {
      // Ignore if conversation was removed
    }
  },

  selectConversation: async (conversationId) => {
    set({ activeConversationId: conversationId, errorBanner: null });
    if (!conversationId) return;

    const alreadyLoaded = get().messagesByConv[conversationId] !== undefined;
    if (!alreadyLoaded) {
      set((state) => ({
        loadingMessagesByConv: { ...state.loadingMessagesByConv, [conversationId]: true },
      }));

      try {
        const res = await apiRequest<{ messages: MessageDTO[]; hasMore: boolean }>(
          `/api/conversations/${conversationId}/messages?limit=30`
        );
        set((state) => ({
          messagesByConv: { ...state.messagesByConv, [conversationId]: res.messages },
          hasMoreByConv: { ...state.hasMoreByConv, [conversationId]: res.hasMore },
          loadingMessagesByConv: { ...state.loadingMessagesByConv, [conversationId]: false },
        }));

        const lastMsg = res.messages[res.messages.length - 1];
        if (lastMsg) {
          get().markConversationRead(conversationId, lastMsg.id);
        }
      } catch (err) {
        set((state) => ({
          loadingMessagesByConv: { ...state.loadingMessagesByConv, [conversationId]: false },
          errorBanner:
            err instanceof ApiError ? err.message : 'Không thể tải lịch sử tin nhắn.',
        }));
      }
    } else {
      const msgs = get().messagesByConv[conversationId] ?? [];
      const lastMsg = msgs[msgs.length - 1];
      if (lastMsg) {
        get().markConversationRead(conversationId, lastMsg.id);
      }
    }
  },

  loadOlderMessages: async (conversationId) => {
    const state = get();
    if (state.loadingOlderByConv[conversationId] || !state.hasMoreByConv[conversationId]) {
      return;
    }

    const existing = state.messagesByConv[conversationId] ?? [];
    const oldest = existing.find((m) => !m.optimisticState);
    if (!oldest) return;

    set((s) => ({
      loadingOlderByConv: { ...s.loadingOlderByConv, [conversationId]: true },
    }));

    try {
      const res = await apiRequest<{ messages: MessageDTO[]; hasMore: boolean }>(
        `/api/conversations/${conversationId}/messages?limit=30&before=${oldest.createdAt}&beforeId=${oldest.id}`
      );
      set((s) => {
        const current = s.messagesByConv[conversationId] ?? [];
        const existingIds = new Set(current.map((m) => m.id));
        const olderUnique = res.messages.filter((m) => !existingIds.has(m.id));
        return {
          messagesByConv: {
            ...s.messagesByConv,
            [conversationId]: [...olderUnique, ...current],
          },
          hasMoreByConv: { ...s.hasMoreByConv, [conversationId]: res.hasMore },
          loadingOlderByConv: { ...s.loadingOlderByConv, [conversationId]: false },
        };
      });
    } catch (err) {
      set((s) => ({
        loadingOlderByConv: { ...s.loadingOlderByConv, [conversationId]: false },
        errorBanner:
          err instanceof ApiError ? err.message : 'Không thể tải thêm tin nhắn cũ.',
      }));
    }
  },

  startDirectConversation: async (targetUserId) => {
    try {
      const res = await apiRequest<{ conversation: ConversationDTO }>('/api/conversations/direct', {
        method: 'POST',
        body: JSON.stringify({ targetUserId }),
      });
      set((state) => {
        const exists = state.conversations.some((c) => c.id === res.conversation.id);
        const list = exists
          ? state.conversations.map((c) => (c.id === res.conversation.id ? res.conversation : c))
          : [res.conversation, ...state.conversations];
        return {
          conversations: sortConversations(list),
          errorBanner: null,
        };
      });
      await get().selectConversation(res.conversation.id);
      return res.conversation;
    } catch (err) {
      set({
        errorBanner:
          err instanceof ApiError ? err.message : 'Không thể tạo cuộc trò chuyện mới.',
      });
      return null;
    }
  },

  createGroupConversation: async (name, memberIds) => {
    try {
      const res = await apiRequest<{ conversation: ConversationDTO }>('/api/conversations/group', {
        method: 'POST',
        body: JSON.stringify({ name, memberIds }),
      });
      set((state) => ({
        conversations: sortConversations([res.conversation, ...state.conversations]),
        errorBanner: null,
      }));
      await get().selectConversation(res.conversation.id);
      return res.conversation;
    } catch (err) {
      set({
        errorBanner: err instanceof ApiError ? err.message : 'Không thể tạo nhóm mới.',
      });
      return null;
    }
  },

  renameGroupConversation: async (conversationId, name) => {
    try {
      const res = await apiRequest<{ conversation: ConversationDTO }>(
        `/api/conversations/${conversationId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ name }),
        }
      );
      set((state) => ({
        conversations: state.conversations.map((c) =>
          c.id === conversationId ? res.conversation : c
        ),
        errorBanner: null,
      }));
      return true;
    } catch (err) {
      set({
        errorBanner: err instanceof ApiError ? err.message : 'Không thể đổi tên nhóm.',
      });
      return false;
    }
  },

  addGroupMembers: async (conversationId, userIds) => {
    try {
      const res = await apiRequest<{ conversation: ConversationDTO }>(
        `/api/conversations/${conversationId}/members`,
        {
          method: 'POST',
          body: JSON.stringify({ userIds }),
        }
      );
      set((state) => ({
        conversations: state.conversations.map((c) =>
          c.id === conversationId ? res.conversation : c
        ),
        errorBanner: null,
      }));
      return true;
    } catch (err) {
      set({
        errorBanner: err instanceof ApiError ? err.message : 'Không thể thêm thành viên vào nhóm.',
      });
      return false;
    }
  },

  removeGroupMember: async (conversationId, userId) => {
    const currentUserId = useAuthStore.getState().user?.id;
    try {
      await apiRequest(`/api/conversations/${conversationId}/members/${userId}`, {
        method: 'DELETE',
      });
      if (userId === currentUserId) {
        set((state) => ({
          conversations: state.conversations.filter((c) => c.id !== conversationId),
          activeConversationId:
            state.activeConversationId === conversationId ? null : state.activeConversationId,
          errorBanner: null,
        }));
      } else {
        await get().refreshSingleConversation(conversationId);
      }
      return true;
    } catch (err) {
      set({
        errorBanner: err instanceof ApiError ? err.message : 'Không thể xóa thành viên.',
      });
      return false;
    }
  },

  sendMessage: async (conversationId, rawContent, replyToMessageId = null) => {
    const content = rawContent.trim();
    if (!content) return;

    const currentUser = useAuthStore.getState().user;
    if (!currentUser) return;

    const clientMessageId = generateClientMessageId();
    const now = Date.now();
    const replyTarget = replyToMessageId
      ? (get().messagesByConv[conversationId] ?? []).find((m) => m.id === replyToMessageId)
      : undefined;

    const optimisticMsg: ClientMessage = {
      id: `temp-${clientMessageId}`,
      conversationId,
      senderId: currentUser.id,
      sender: {
        id: currentUser.id,
        username: currentUser.username,
        displayName: currentUser.displayName,
        avatarAttachmentId: currentUser.avatarAttachmentId,
        isSystem: false,
      },
      clientMessageId,
      type: 'text',
      content,
      replyToMessageId: replyToMessageId ?? null,
      replyTo: replyTarget
        ? {
            id: replyTarget.id,
            senderId: replyTarget.senderId,
            senderDisplayName: replyTarget.sender.displayName,
            type: replyTarget.type,
            content: replyTarget.content,
            isRecalled: replyTarget.isRecalled,
            hasAttachment: replyTarget.attachments.length > 0,
          }
        : null,
      attachments: [],
      isRecalled: false,
      recalledAt: null,
      status: 'sent',
      reactions: [],
      createdAt: now,
      updatedAt: now,
      optimisticState: 'sending',
    };

    set((state) => {
      const list = state.messagesByConv[conversationId] ?? [];
      return {
        messagesByConv: {
          ...state.messagesByConv,
          [conversationId]: [...list, optimisticMsg],
        },
        conversations: sortConversations(
          state.conversations.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  lastMessageAt: now,
                  lastMessage: {
                    id: optimisticMsg.id,
                    senderId: currentUser.id,
                    senderDisplayName: currentUser.displayName,
                    type: 'text',
                    content,
                    isRecalled: false,
                    createdAt: now,
                  },
                }
              : c
          )
        ),
      };
    });

    try {
      const ack = await socketManager.emitWithAck<{
        ok: boolean;
        message?: MessageDTO;
        error?: string;
      }>(SOCKET_EVENTS.MESSAGE_SEND, {
        conversationId,
        content,
        clientMessageId,
        ...(replyToMessageId ? { replyToMessageId } : {}),
      });

      if (!ack.ok || !ack.message) {
        throw new Error(ack.error || 'Không thể gửi tin nhắn.');
      }

      const confirmed = ack.message;
      set((state) => {
        const list = state.messagesByConv[conversationId] ?? [];
        const hasReal = list.some((m) => m.id === confirmed.id);
        const nextList = hasReal
          ? list.filter((m) => m.clientMessageId !== clientMessageId || m.id === confirmed.id)
          : list.map((m) => (m.clientMessageId === clientMessageId ? { ...confirmed } : m));

        return {
          messagesByConv: {
            ...state.messagesByConv,
            [conversationId]: nextList,
          },
        };
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Gửi tin nhắn thất bại.';
      set((state) => {
        const list = state.messagesByConv[conversationId] ?? [];
        return {
          messagesByConv: {
            ...state.messagesByConv,
            [conversationId]: list.map((m) =>
              m.clientMessageId === clientMessageId
                ? { ...m, optimisticState: 'failed', errorMessage }
                : m
            ),
          },
        };
      });
    }
  },

  sendAttachmentMessage: async (conversationId, { content, file, replyToMessageId }) => {
    const clientMessageId = generateClientMessageId();
    const formData = new FormData();
    formData.append('file', file);
    if (content && content.trim().length > 0) {
      formData.append('content', content.trim());
    }
    formData.append('clientMessageId', clientMessageId);
    if (replyToMessageId) {
      formData.append('replyToMessageId', replyToMessageId);
    }

    try {
      const res = await apiRequest<{ message: MessageDTO }>(
        `/api/conversations/${conversationId}/messages`,
        {
          method: 'POST',
          body: formData,
        }
      );

      // Upsert immediately in case socket event hasn't arrived yet
      const confirmed = res.message;
      set((state) => {
        const existingList = state.messagesByConv[conversationId] ?? [];
        const exists = existingList.some((m) => m.id === confirmed.id);
        const nextList = exists
          ? existingList
          : [...existingList, confirmed].sort((a, b) => a.createdAt - b.createdAt);

        return {
          messagesByConv: { ...state.messagesByConv, [conversationId]: nextList },
          conversations: sortConversations(
            state.conversations.map((c) =>
              c.id === conversationId
                ? {
                    ...c,
                    lastMessageAt: confirmed.createdAt,
                    lastMessage: {
                      id: confirmed.id,
                      senderId: confirmed.senderId,
                      senderDisplayName: confirmed.sender.displayName,
                      type: confirmed.type,
                      content: confirmed.content,
                      isRecalled: false,
                      createdAt: confirmed.createdAt,
                    },
                  }
                : c
            )
          ),
          errorBanner: null,
        };
      });
      return true;
    } catch (err) {
      set({
        errorBanner:
          err instanceof ApiError ? err.message : 'Không thể tải tệp đính kèm lên máy chủ.',
      });
      return false;
    }
  },

  retryFailedMessage: async (conversationId, clientMessageId) => {
    const list = get().messagesByConv[conversationId] ?? [];
    const target = list.find((m) => m.clientMessageId === clientMessageId);
    if (!target || !target.content) return;

    set((state) => ({
      messagesByConv: {
        ...state.messagesByConv,
        [conversationId]: (state.messagesByConv[conversationId] ?? []).map((m) =>
          m.clientMessageId === clientMessageId
            ? { ...m, optimisticState: 'sending', errorMessage: undefined }
            : m
        ),
      },
    }));

    try {
      const ack = await socketManager.emitWithAck<{
        ok: boolean;
        message?: MessageDTO;
        error?: string;
      }>(SOCKET_EVENTS.MESSAGE_SEND, {
        conversationId,
        content: target.content,
        clientMessageId,
        ...(target.replyToMessageId ? { replyToMessageId: target.replyToMessageId } : {}),
      });

      if (!ack.ok || !ack.message) {
        throw new Error(ack.error || 'Không thể gửi lại tin nhắn.');
      }

      const confirmed = ack.message;
      set((state) => ({
        messagesByConv: {
          ...state.messagesByConv,
          [conversationId]: (state.messagesByConv[conversationId] ?? []).map((m) =>
            m.clientMessageId === clientMessageId ? { ...confirmed } : m
          ),
        },
      }));
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Gửi lại thất bại.';
      set((state) => ({
        messagesByConv: {
          ...state.messagesByConv,
          [conversationId]: (state.messagesByConv[conversationId] ?? []).map((m) =>
            m.clientMessageId === clientMessageId
              ? { ...m, optimisticState: 'failed', errorMessage }
              : m
          ),
        },
      }));
    }
  },

  toggleReaction: async (messageId, emoji) => {
    try {
      const res = await apiRequest<{
        conversationId: string;
        messageId: string;
        reactions: MessageReactionDTO[];
      }>(`/api/messages/${messageId}/reactions`, {
        method: 'POST',
        body: JSON.stringify({ emoji }),
      });

      set((state) => {
        const msgs = state.messagesByConv[res.conversationId];
        if (!msgs) return state;
        return {
          messagesByConv: {
            ...state.messagesByConv,
            [res.conversationId]: msgs.map((m) =>
              m.id === res.messageId ? { ...m, reactions: res.reactions } : m
            ),
          },
        };
      });
    } catch (err) {
      set({
        errorBanner:
          err instanceof ApiError ? err.message : 'Không thể cập nhật biểu tượng cảm xúc.',
      });
    }
  },

  recallMessage: async (messageId) => {
    try {
      const res = await apiRequest<{
        conversationId: string;
        messageId: string;
        recalledAt: number;
      }>(`/api/messages/${messageId}/recall`, {
        method: 'POST',
      });

      set((state) => {
        const msgs = state.messagesByConv[res.conversationId];
        const nextMsgs = msgs
          ? msgs.map((m) => {
              if (m.id === res.messageId) {
                return {
                  ...m,
                  content: null,
                  attachments: [],
                  reactions: [],
                  isRecalled: true,
                  recalledAt: res.recalledAt,
                };
              }
              if (m.replyTo?.id === res.messageId) {
                return {
                  ...m,
                  replyTo: {
                    ...m.replyTo,
                    content: null,
                    isRecalled: true,
                    hasAttachment: false,
                  },
                };
              }
              return m;
            })
          : msgs;

        return {
          messagesByConv: nextMsgs
            ? { ...state.messagesByConv, [res.conversationId]: nextMsgs }
            : state.messagesByConv,
          conversations: state.conversations.map((c) =>
            c.id === res.conversationId && c.lastMessage?.id === res.messageId
              ? { ...c, lastMessage: { ...c.lastMessage, content: null, isRecalled: true } }
              : c
          ),
        };
      });
    } catch (err) {
      set({
        errorBanner: err instanceof ApiError ? err.message : 'Không thể thu hồi tin nhắn.',
      });
    }
  },

  uploadAvatar: async (file) => {
    const formData = new FormData();
    formData.append('avatar', file);
    try {
      const res = await apiRequest<{ user: PublicUser }>('/api/users/me/avatar', {
        method: 'POST',
        body: formData,
      });
      useAuthStore.getState().updateUser(res.user);
      void get().fetchConversations();
      return res.user;
    } catch (err) {
      set({
        errorBanner: err instanceof ApiError ? err.message : 'Không thể cập nhật ảnh đại diện.',
      });
      return null;
    }
  },

  markConversationRead: (conversationId, messageId) => {
    set((state) => ({
      conversations: state.conversations.map((c) =>
        c.id === conversationId ? { ...c, unreadCount: 0 } : c
      ),
    }));
    socketManager.emit(SOCKET_EVENTS.MESSAGE_READ, {
      conversationId,
      ...(messageId ? { messageId } : {}),
    });
  },

  emitTypingStart: (conversationId) => {
    socketManager.emit(SOCKET_EVENTS.TYPING_START, { conversationId });
  },

  emitTypingStop: (conversationId) => {
    socketManager.emit(SOCKET_EVENTS.TYPING_STOP, { conversationId });
  },

  reset: () => {
    clearAllTypingTimers();
    clearMediaCache();
    socketManager.disconnect();
    set({
      conversations: [],
      activeConversationId: null,
      messagesByConv: {},
      hasMoreByConv: {},
      typingByConv: {},
      aiStreamByConv: {},
      aiSuggestionsByConv: {},
      aiErrorByConv: {},
      loadingConversations: false,
      loadingMessagesByConv: {},
      loadingOlderByConv: {},
      socketStatus: 'disconnected',
      errorBanner: null,
    });
  },
}));
