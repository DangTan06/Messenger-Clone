import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { apiRequest } from '../api/http';
import { useAuthStore } from '../stores/authStore';
import { useChatStore } from '../stores/chatStore';
import { useUiStore } from '../stores/uiStore';
import type { ConversationDTO, UserSearchResultDTO } from '../types/chat';
import {
  formatConversationTime,
  formatLastSeen,
  getConversationPeer,
  getConversationTitle,
} from '../utils/format';
import { Avatar } from './Avatar';
import {
  CloseIcon,
  LogOutIcon,
  MoonIcon,
  NewChatIcon,
  SearchIcon,
  SunIcon,
  UsersIcon,
} from './Icons';

interface ConversationSidebarProps {
  onSelectConversation: (conversationId: string) => void;
}

interface MessageSearchHitDTO {
  messageId: string;
  conversationId: string;
  conversationType: 'direct' | 'group' | 'ai';
  conversationName: string | null;
  senderId: string;
  senderDisplayName: string;
  content: string;
  createdAt: number;
}

export function ConversationSidebar({ onSelectConversation }: ConversationSidebarProps) {
  const currentUser = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  const conversations = useChatStore((s) => s.conversations);
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  const loadingConversations = useChatStore((s) => s.loadingConversations);
  const startDirectConversation = useChatStore((s) => s.startDirectConversation);
  const createGroupConversation = useChatStore((s) => s.createGroupConversation);
  const resetChat = useChatStore((s) => s.reset);

  const theme = useUiStore((s) => s.theme);
  const toggleTheme = useUiStore((s) => s.toggleTheme);

  const [filterText, setFilterText] = useState('');
  const [searchMode, setSearchMode] = useState<'conversations' | 'messages'>('conversations');
  const [msgHits, setMsgHits] = useState<MessageSearchHitDTO[]>([]);
  const [msgSearchHasMore, setMsgSearchHasMore] = useState(false);
  const [msgSearchOffset, setMsgSearchOffset] = useState(0);
  const [searchingMessages, setSearchingMessages] = useState(false);
  const [msgSearchError, setMsgSearchError] = useState<string | null>(null);
  const [composeMode, setComposeMode] = useState<'none' | 'direct' | 'group'>('none');
  const [userQuery, setUserQuery] = useState('');
  const [userResults, setUserResults] = useState<UserSearchResultDTO[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [startingUserId, setStartingUserId] = useState<string | null>(null);

  // Group creation state
  const [groupName, setGroupName] = useState('');
  const [selectedMembers, setSelectedMembers] = useState<UserSearchResultDTO[]>([]);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupFormError, setGroupFormError] = useState<string | null>(null);

  useEffect(() => {
    if (composeMode === 'none') return;
    let cancelled = false;
    setSearchingUsers(true);

    const timer = setTimeout(() => {
      void apiRequest<{ users: UserSearchResultDTO[] }>(
        `/api/users/search?q=${encodeURIComponent(userQuery.trim())}&limit=25`
      )
        .then((res) => {
          if (!cancelled) {
            setUserResults(res.users);
            setSearchingUsers(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setUserResults([]);
            setSearchingUsers(false);
          }
        });
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [composeMode, userQuery]);

  useEffect(() => {
    if (composeMode !== 'none' || searchMode !== 'messages') return;
    const trimmed = filterText.trim();
    if (!trimmed) {
      setMsgHits([]);
      setMsgSearchHasMore(false);
      setMsgSearchOffset(0);
      setMsgSearchError(null);
      return;
    }

    let cancelled = false;
    setSearchingMessages(true);
    setMsgSearchError(null);

    const timer = setTimeout(() => {
      void apiRequest<{
        results: MessageSearchHitDTO[];
        hasMore: boolean;
        offset: number;
        limit: number;
      }>(`/api/search/messages?q=${encodeURIComponent(trimmed)}&limit=20&offset=0`)
        .then((res) => {
          if (!cancelled) {
            setMsgHits(res.results);
            setMsgSearchHasMore(res.hasMore);
            setMsgSearchOffset(res.results.length);
            setSearchingMessages(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setMsgSearchError('Không thể tìm kiếm tin nhắn lúc này.');
            setSearchingMessages(false);
          }
        });
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [composeMode, searchMode, filterText]);

  async function handleLoadMoreSearchHits() {
    const trimmed = filterText.trim();
    if (!trimmed || searchingMessages || !msgSearchHasMore) return;
    setSearchingMessages(true);
    try {
      const res = await apiRequest<{
        results: MessageSearchHitDTO[];
        hasMore: boolean;
      }>(
        `/api/search/messages?q=${encodeURIComponent(trimmed)}&limit=20&offset=${msgSearchOffset}`
      );
      setMsgHits((prev) => [...prev, ...res.results]);
      setMsgSearchHasMore(res.hasMore);
      setMsgSearchOffset((prev) => prev + res.results.length);
    } finally {
      setSearchingMessages(false);
    }
  }

  const filteredConversations = useMemo(() => {
    if (!currentUser) return [];
    const q = filterText.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((conv) => {
      const title = getConversationTitle(conv, currentUser.id).toLowerCase();
      const preview = conv.lastMessage?.content?.toLowerCase() ?? '';
      return title.includes(q) || preview.includes(q);
    });
  }, [conversations, filterText, currentUser]);

  function openCompose(mode: 'direct' | 'group') {
    setComposeMode((prev) => (prev === mode ? 'none' : mode));
    setUserQuery('');
    setGroupFormError(null);
  }

  function closeCompose() {
    setComposeMode('none');
    setUserQuery('');
    setGroupName('');
    setSelectedMembers([]);
    setGroupFormError(null);
  }

  function toggleGroupMember(user: UserSearchResultDTO) {
    setSelectedMembers((prev) => {
      if (prev.some((m) => m.id === user.id)) {
        return prev.filter((m) => m.id !== user.id);
      }
      return [...prev, user];
    });
  }

  async function handleStartDirect(userId: string) {
    setStartingUserId(userId);
    try {
      const conv = await startDirectConversation(userId);
      if (conv) {
        closeCompose();
        onSelectConversation(conv.id);
      }
    } finally {
      setStartingUserId(null);
    }
  }

  async function handleCreateGroup(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setGroupFormError(null);
    const trimmed = groupName.trim();
    if (trimmed.length < 2 || trimmed.length > 60) {
      setGroupFormError('Tên nhóm phải từ 2 đến 60 ký tự.');
      return;
    }
    if (selectedMembers.length === 0) {
      setGroupFormError('Vui lòng chọn ít nhất 1 thành viên để tạo nhóm.');
      return;
    }

    setCreatingGroup(true);
    try {
      const conv = await createGroupConversation(
        trimmed,
        selectedMembers.map((m) => m.id)
      );
      if (conv) {
        closeCompose();
        onSelectConversation(conv.id);
      }
    } finally {
      setCreatingGroup(false);
    }
  }

  async function handleLogout() {
    resetChat();
    await logout();
  }

  function renderPreview(conv: ConversationDTO): string {
    if (!conv.lastMessage) {
      return conv.type === 'ai'
        ? 'Trợ lý hướng dẫn sử dụng Messener Fake'
        : conv.type === 'group'
          ? `${conv.members.length} thành viên · Chưa có tin nhắn`
          : 'Chưa có tin nhắn nào';
    }
    if (conv.lastMessage.isRecalled) {
      return 'Tin nhắn đã được thu hồi';
    }
    const prefix =
      currentUser && conv.lastMessage.senderId === currentUser.id
        ? 'Bạn: '
        : conv.type === 'group'
          ? `${conv.lastMessage.senderDisplayName}: `
          : '';
    const fallbackMedia =
      conv.lastMessage.type === 'image' ? '[Hình ảnh]' : '[Tệp đính kèm]';
    const text = conv.lastMessage.content || fallbackMedia;
    return `${prefix}${text}`;
  }

  if (!currentUser) return null;

  return (
    <aside className="flex h-full w-full flex-col border-r border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900/95">
      {/* Top header */}
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5 dark:border-slate-800">
        <div className="flex min-w-0 items-center gap-2.5">
          <Avatar
            name={currentUser.displayName}
            seed={currentUser.id}
            avatarAttachmentId={currentUser.avatarAttachmentId}
            size="sm"
            ringClass="ring-slate-50 dark:ring-slate-900"
          />
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Messener Fake
            </h1>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
              {currentUser.displayName}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => openCompose('direct')}
            title="Tin nhắn mới"
            aria-label="Tin nhắn mới"
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              composeMode === 'direct'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
            }`}
          >
            <NewChatIcon className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => openCompose('group')}
            title="Tạo nhóm mới"
            aria-label="Tạo nhóm mới"
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              composeMode === 'group'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
            }`}
          >
            <UsersIcon className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'light' ? 'Chuyển sang chế độ tối' : 'Chuyển sang chế độ sáng'}
            aria-label={theme === 'light' ? 'Chuyển sang chế độ tối' : 'Chuyển sang chế độ sáng'}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            {theme === 'light' ? <MoonIcon className="h-4 w-4" /> : <SunIcon className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => void handleLogout()}
            title="Đăng xuất"
            aria-label="Đăng xuất"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition hover:bg-red-50 hover:text-red-600 dark:text-slate-300 dark:hover:bg-red-950/60 dark:hover:text-red-400"
          >
            <LogOutIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Inline Compose Panel: Direct Chat or Create Group */}
      {composeMode !== 'none' ? (
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="border-b border-slate-200 px-3.5 py-3 dark:border-slate-800">
            <div className="mb-2.5 flex items-center justify-between">
              <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setComposeMode('direct')}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    composeMode === 'direct'
                      ? 'bg-white text-slate-900 shadow-2xs dark:bg-slate-950 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Chat 1-1
                </button>
                <button
                  type="button"
                  onClick={() => setComposeMode('group')}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    composeMode === 'group'
                      ? 'bg-white text-slate-900 shadow-2xs dark:bg-slate-950 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Tạo nhóm
                </button>
              </div>
              <button
                type="button"
                onClick={closeCompose}
                aria-label="Đóng khung tạo hội thoại"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                <CloseIcon className="h-4 w-4" />
              </button>
            </div>

            {composeMode === 'group' && (
              <form onSubmit={handleCreateGroup} className="mb-2.5 space-y-2">
                <input
                  type="text"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  maxLength={60}
                  placeholder="Nhập tên nhóm (2–60 ký tự)..."
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />

                {selectedMembers.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedMembers.map((m) => (
                      <span
                        key={m.id}
                        className="inline-flex items-center gap-1 rounded-full bg-blue-600/10 px-2.5 py-0.5 text-xs font-medium text-blue-700 dark:bg-blue-500/20 dark:text-blue-300"
                      >
                        {m.displayName}
                        <button
                          type="button"
                          onClick={() => toggleGroupMember(m)}
                          aria-label={`Bỏ chọn ${m.displayName}`}
                          className="hover:text-blue-900 dark:hover:text-white"
                        >
                          <CloseIcon className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {groupFormError && (
                  <p className="text-xs text-red-600 dark:text-red-400">{groupFormError}</p>
                )}

                <button
                  type="submit"
                  disabled={creatingGroup}
                  className="w-full rounded-xl bg-blue-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:opacity-60"
                >
                  {creatingGroup
                    ? 'Đang tạo nhóm...'
                    : `Tạo nhóm (${selectedMembers.length} thành viên)`}
                </button>
              </form>
            )}

            <div className="relative">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                autoFocus={composeMode === 'direct'}
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                placeholder={
                  composeMode === 'group'
                    ? 'Tìm thành viên để thêm vào nhóm...'
                    : 'Tìm theo tên hoặc @username...'
                }
                className="w-full rounded-xl border border-slate-200 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="chat-scroll flex-1 overflow-y-auto p-2">
            {searchingUsers ? (
              <div className="space-y-2 p-2">
                {[1, 2, 3].map((idx) => (
                  <div key={idx} className="flex items-center gap-3 rounded-xl p-2">
                    <div className="h-10 w-10 animate-pulse rounded-full bg-slate-200 dark:bg-slate-800" />
                    <div className="flex-1 space-y-1.5">
                      <div className="h-3.5 w-28 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                      <div className="h-3 w-20 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                    </div>
                  </div>
                ))}
              </div>
            ) : userResults.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  Chưa tìm thấy người dùng phù hợp
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Thử nhập tên hiển thị hoặc tên đăng nhập khác.
                </p>
              </div>
            ) : (
              <ul className="space-y-1">
                {userResults.map((user) => {
                  const isSelected = selectedMembers.some((m) => m.id === user.id);
                  return (
                    <li key={user.id}>
                      <button
                        type="button"
                        disabled={startingUserId === user.id}
                        onClick={() =>
                          composeMode === 'group'
                            ? toggleGroupMember(user)
                            : void handleStartDirect(user.id)
                        }
                        className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition disabled:opacity-60 ${
                          composeMode === 'group' && isSelected
                            ? 'bg-blue-600/10 ring-1 ring-blue-600/25 dark:bg-blue-500/15'
                            : 'hover:bg-slate-200/60 dark:hover:bg-slate-800/80'
                        }`}
                      >
                        <Avatar
                          name={user.displayName}
                          seed={user.id}
                          avatarAttachmentId={user.avatarAttachmentId}
                          isOnline={user.isOnline}
                          ringClass="ring-slate-50 dark:ring-slate-900"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                            {user.displayName}
                          </p>
                          <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                            @{user.username} · {formatLastSeen(user.isOnline, user.lastSeenAt)}
                          </p>
                        </div>
                        {composeMode === 'group' && (
                          <span
                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs font-bold ${
                              isSelected
                                ? 'border-blue-600 bg-blue-600 text-white'
                                : 'border-slate-300 dark:border-slate-600'
                            }`}
                          >
                            {isSelected ? '✓' : ''}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Filter existing conversations OR search encrypted messages in RAM */}
          <div className="space-y-2 px-3.5 py-3">
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder={
                  searchMode === 'messages'
                    ? 'Tìm nội dung tin nhắn của bạn...'
                    : 'Lọc cuộc trò chuyện...'
                }
                className="w-full rounded-xl border border-slate-200 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div className="grid grid-cols-2 rounded-lg bg-slate-200/70 p-0.5 text-xs dark:bg-slate-800">
              <button
                type="button"
                onClick={() => setSearchMode('conversations')}
                className={`rounded-md py-1 font-medium transition ${
                  searchMode === 'conversations'
                    ? 'bg-white text-slate-900 shadow-2xs dark:bg-slate-950 dark:text-white'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Hội thoại
              </button>
              <button
                type="button"
                onClick={() => setSearchMode('messages')}
                className={`rounded-md py-1 font-medium transition ${
                  searchMode === 'messages'
                    ? 'bg-white text-slate-900 shadow-2xs dark:bg-slate-950 dark:text-white'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Tìm tin nhắn
              </button>
            </div>
          </div>

          {searchMode === 'messages' ? (
            <div className="chat-scroll flex-1 overflow-y-auto px-2 pb-3">
              {!filterText.trim() ? (
                <div className="px-4 py-10 text-center">
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                    Tìm kiếm trong các hội thoại của bạn
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Nhập từ khóa tiếng Việt có dấu hoặc không dấu. Máy chủ chỉ giải mã trong bộ nhớ
                    RAM các hội thoại bạn có quyền truy cập.
                  </p>
                </div>
              ) : searchingMessages && msgHits.length === 0 ? (
                <div className="space-y-2 p-2">
                  {[1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className="h-14 animate-pulse rounded-xl bg-slate-200/80 dark:bg-slate-800"
                    />
                  ))}
                </div>
              ) : msgSearchError ? (
                <p className="px-4 py-6 text-center text-xs text-red-600 dark:text-red-400">
                  {msgSearchError}
                </p>
              ) : msgHits.length === 0 ? (
                <p className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                  Không tìm thấy tin nhắn nào khớp từ khóa.
                </p>
              ) : (
                <div className="space-y-1.5">
                  <ul className="space-y-1">
                    {msgHits.map((hit) => (
                      <li key={hit.messageId}>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectConversation(hit.conversationId);
                          }}
                          className="w-full rounded-xl bg-white px-3 py-2.5 text-left ring-1 ring-slate-200/80 transition hover:bg-blue-50/60 hover:ring-blue-300 dark:bg-slate-950/70 dark:ring-slate-800 dark:hover:bg-slate-800"
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {hit.conversationName || 'Cuộc trò chuyện'}
                            </span>
                            <span className="shrink-0 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                              {formatConversationTime(hit.createdAt)}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-xs text-slate-600 dark:text-slate-300">
                            <span className="font-medium">{hit.senderDisplayName}:</span>{' '}
                            {hit.content}
                          </p>
                        </button>
                      </li>
                    ))}
                  </ul>
                  {msgSearchHasMore && (
                    <button
                      type="button"
                      disabled={searchingMessages}
                      onClick={() => void handleLoadMoreSearchHits()}
                      className="mt-2 w-full rounded-xl border border-slate-200 bg-white py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-60 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300"
                    >
                      {searchingMessages ? 'Đang tải...' : 'Xem thêm kết quả'}
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            /* Conversation list */
            <nav
            aria-label="Danh sách cuộc trò chuyện"
            className="chat-scroll flex-1 overflow-y-auto px-2 pb-3"
          >
            {loadingConversations ? (
              <div className="space-y-2 px-1">
                {[1, 2, 3, 4].map((idx) => (
                  <div key={idx} className="flex items-center gap-3 rounded-xl p-2.5">
                    <div className="h-10 w-10 animate-pulse rounded-full bg-slate-200 dark:bg-slate-800" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3.5 w-32 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                      <div className="h-3 w-44 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredConversations.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  {filterText.trim()
                    ? 'Không có cuộc trò chuyện khớp bộ lọc'
                    : 'Chưa có cuộc trò chuyện nào'}
                </p>
                {!filterText.trim() && (
                  <button
                    type="button"
                    onClick={() => openCompose('direct')}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-blue-700"
                  >
                    <NewChatIcon className="h-3.5 w-3.5" />
                    Bắt đầu nhắn tin mới
                  </button>
                )}
              </div>
            ) : (
              <ul className="space-y-1">
                {filteredConversations.map((conv) => {
                  const isActive = conv.id === activeConversationId;
                  const title = getConversationTitle(conv, currentUser.id);
                  const peer = getConversationPeer(conv, currentUser.id);
                  const isSystem = conv.type === 'ai' || Boolean(peer?.isSystem);
                  const isGroup = conv.type === 'group';
                  const isOnline = isSystem ? true : Boolean(peer?.isOnline);
                  const timestamp = conv.lastMessage?.createdAt ?? conv.lastMessageAt;

                  return (
                    <li key={conv.id}>
                      <button
                        type="button"
                        onClick={() => onSelectConversation(conv.id)}
                        className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition duration-150 ${
                          isActive
                            ? 'bg-blue-600/10 text-slate-900 ring-1 ring-blue-600/20 dark:bg-blue-500/15 dark:text-white dark:ring-blue-400/25'
                            : 'text-slate-700 hover:bg-slate-200/60 dark:text-slate-200 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <Avatar
                          name={title}
                          seed={peer?.id ?? conv.id}
                          avatarAttachmentId={peer?.avatarAttachmentId ?? null}
                          isOnline={isOnline}
                          isSystem={isSystem}
                          isGroup={isGroup}
                          ringClass={
                            isActive
                              ? 'ring-blue-50 dark:ring-slate-900'
                              : 'ring-slate-50 dark:ring-slate-900'
                          }
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span
                              className={`truncate text-sm ${
                                conv.unreadCount > 0 || isActive ? 'font-semibold' : 'font-medium'
                              } text-slate-900 dark:text-slate-100`}
                            >
                              {title}
                            </span>
                            <span className="shrink-0 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                              {formatConversationTime(timestamp)}
                            </span>
                          </div>

                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <p
                              className={`truncate text-xs ${
                                conv.unreadCount > 0
                                  ? 'font-medium text-slate-800 dark:text-slate-200'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {renderPreview(conv)}
                            </p>
                            {conv.unreadCount > 0 && (
                              <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-blue-600 px-1.5 text-[11px] font-semibold tabular-nums text-white">
                                {conv.unreadCount > 99 ? '99+' : conv.unreadCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </nav>
          )}
        </>
      )}
    </aside>
  );
}
