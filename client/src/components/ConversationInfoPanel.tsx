import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { apiRequest, ApiError } from '../api/http';
import { useAuthStore } from '../stores/authStore';
import { useChatStore } from '../stores/chatStore';
import type { PublicUser } from '../types/auth';
import type { ConversationDTO, UserSearchResultDTO } from '../types/chat';
import { formatLastSeen, getConversationPeer, getConversationTitle } from '../utils/format';
import { Avatar } from './Avatar';
import {
  CameraIcon,
  CloseIcon,
  EditIcon,
  SearchIcon,
  ShieldLockIcon,
  UserPlusIcon,
} from './Icons';

interface ConversationInfoPanelProps {
  conversation: ConversationDTO | null;
  onClose: () => void;
}

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

export function ConversationInfoPanel({ conversation, onClose }: ConversationInfoPanelProps) {
  const currentUser = useAuthStore((s) => s.user);
  const updateUser = useAuthStore((s) => s.updateUser);
  const clearSession = useAuthStore((s) => s.clearSession);
  const logout = useAuthStore((s) => s.logout);
  const logoutAll = useAuthStore((s) => s.logoutAll);

  const resetChat = useChatStore((s) => s.reset);
  const fetchConversations = useChatStore((s) => s.fetchConversations);
  const renameGroupConversation = useChatStore((s) => s.renameGroupConversation);
  const addGroupMembers = useChatStore((s) => s.addGroupMembers);
  const removeGroupMember = useChatStore((s) => s.removeGroupMember);
  const uploadAvatar = useChatStore((s) => s.uploadAvatar);

  // Profile state
  const [editingName, setEditingName] = useState(false);
  const [nextDisplayName, setNextDisplayName] = useState(currentUser?.displayName ?? '');
  const [savingName, setSavingName] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  // Group admin state
  const [renamingGroup, setRenamingGroup] = useState(false);
  const [nextGroupName, setNextGroupName] = useState('');
  const [savingGroupName, setSavingGroupName] = useState(false);

  const [showAddMember, setShowAddMember] = useState(false);
  const [memberSearchQuery, setMemberSearchQuery] = useState('');
  const [memberSearchResults, setMemberSearchResults] = useState<UserSearchResultDTO[]>([]);
  const [confirmLeaveGroup, setConfirmLeaveGroup] = useState(false);

  // Account deletion state
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setRenamingGroup(false);
    setShowAddMember(false);
    setConfirmLeaveGroup(false);
    setMemberSearchQuery('');
  }, [conversation?.id]);

  useEffect(() => {
    if (!showAddMember || !conversation) return;
    let cancelled = false;
    const existingIds = new Set(conversation.members.map((m) => m.id));

    const timer = setTimeout(() => {
      void apiRequest<{ users: UserSearchResultDTO[] }>(
        `/api/users/search?q=${encodeURIComponent(memberSearchQuery.trim())}&limit=15`
      )
        .then((res) => {
          if (!cancelled) {
            setMemberSearchResults(res.users.filter((u) => !existingIds.has(u.id)));
          }
        })
        .catch(() => {
          if (!cancelled) setMemberSearchResults([]);
        });
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [showAddMember, memberSearchQuery, conversation]);

  if (!currentUser) return null;

  const title = conversation ? getConversationTitle(conversation, currentUser.id) : null;
  const peer = conversation ? getConversationPeer(conversation, currentUser.id) : null;
  const isSystem = Boolean(conversation?.type === 'ai' || peer?.isSystem);
  const isGroup = conversation?.type === 'group';
  const isOnline = isSystem ? true : Boolean(peer?.isOnline);
  const currentMemberRecord = conversation?.members.find((m) => m.id === currentUser.id);
  const isGroupAdmin = Boolean(isGroup && currentMemberRecord?.role === 'admin');

  async function handleSaveDisplayName(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = nextDisplayName.trim();
    if (trimmed.length < 2 || trimmed.length > 50) {
      setProfileFeedback('Tên hiển thị phải từ 2 đến 50 ký tự.');
      return;
    }
    setSavingName(true);
    setProfileFeedback(null);
    try {
      const res = await apiRequest<{ user: PublicUser }>('/api/users/me', {
        method: 'PATCH',
        body: JSON.stringify({ displayName: trimmed }),
      });
      updateUser(res.user);
      setEditingName(false);
      setProfileFeedback('Đã cập nhật tên hiển thị.');
      void fetchConversations();
    } catch (err) {
      setProfileFeedback(
        err instanceof ApiError ? err.message : 'Không thể cập nhật tên hiển thị.'
      );
    } finally {
      setSavingName(false);
    }
  }

  async function handleAvatarSelect(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_AVATAR_BYTES) {
      setProfileFeedback('Ảnh đại diện tối đa 2 MB.');
      return;
    }
    setUploadingAvatar(true);
    setProfileFeedback(null);
    try {
      const updated = await uploadAvatar(file);
      if (updated) {
        setProfileFeedback('Đã cập nhật ảnh đại diện mã hóa thành công.');
      }
    } finally {
      setUploadingAvatar(false);
    }
  }

  async function handleRenameGroup(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!conversation) return;
    const trimmed = nextGroupName.trim();
    if (trimmed.length < 2 || trimmed.length > 60) return;
    setSavingGroupName(true);
    try {
      const ok = await renameGroupConversation(conversation.id, trimmed);
      if (ok) setRenamingGroup(false);
    } finally {
      setSavingGroupName(false);
    }
  }

  async function handleLogout(allDevices: boolean) {
    resetChat();
    if (allDevices) {
      await logoutAll();
    } else {
      await logout();
    }
  }

  async function handleDeleteAccount(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setDeleteError(null);
    if (!deletePassword) {
      setDeleteError('Vui lòng nhập mật khẩu để xác nhận.');
      return;
    }
    setDeletingAccount(true);
    try {
      await apiRequest('/api/users/me', {
        method: 'DELETE',
        body: JSON.stringify({ password: deletePassword }),
      });
      resetChat();
      clearSession();
    } catch (err) {
      setDeleteError(
        err instanceof ApiError ? err.message : 'Không thể xóa tài khoản lúc này.'
      );
      setDeletingAccount(false);
    }
  }

  return (
    <aside className="flex h-full w-full flex-col border-l border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900/95">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5 dark:border-slate-800">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Thông tin hội thoại
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng bảng thông tin"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
        >
          <CloseIcon className="h-4 w-4" />
        </button>
      </div>

      <div className="chat-scroll flex-1 space-y-6 overflow-y-auto p-4">
        {conversation && title ? (
          <>
            {/* Conversation identity */}
            <div className="flex flex-col items-center text-center">
              <Avatar
                name={title}
                seed={peer?.id ?? conversation.id}
                avatarAttachmentId={peer?.avatarAttachmentId ?? null}
                size="lg"
                isOnline={isOnline}
                isSystem={isSystem}
                isGroup={isGroup}
                ringClass="ring-slate-50 dark:ring-slate-900"
              />

              {renamingGroup && isGroupAdmin ? (
                <form onSubmit={handleRenameGroup} className="mt-3 w-full space-y-2">
                  <input
                    type="text"
                    value={nextGroupName}
                    onChange={(e) => setNextGroupName(e.target.value)}
                    maxLength={60}
                    autoFocus
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-center text-sm text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                  <div className="flex justify-center gap-2">
                    <button
                      type="submit"
                      disabled={savingGroupName}
                      className="rounded-lg bg-blue-600 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                    >
                      {savingGroupName ? 'Đang lưu...' : 'Lưu tên nhóm'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenamingGroup(false)}
                      className="rounded-lg border border-slate-300 px-3 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
                    >
                      Hủy
                    </button>
                  </div>
                </form>
              ) : (
                <div className="mt-3 flex items-center justify-center gap-1.5">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    {title}
                  </h3>
                  {isGroupAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setNextGroupName(conversation.name ?? '');
                        setRenamingGroup(true);
                      }}
                      title="Đổi tên nhóm"
                      aria-label="Đổi tên nhóm"
                      className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    >
                      <EditIcon className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}

              {peer && (
                <p className="text-xs text-slate-500 dark:text-slate-400">@{peer.username}</p>
              )}
              <p className="mt-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                {isGroup
                  ? `${conversation.members.length} thành viên`
                  : formatLastSeen(isOnline, peer?.lastSeenAt ?? null, isSystem)}
              </p>
            </div>

            {/* Honest encryption notice */}
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-950/70">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                <ShieldLockIcon className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Bảo vệ dữ liệu nội bộ
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                Tin nhắn, tệp đính kèm và ảnh đại diện được mã hóa lưu trữ phía máy chủ bằng
                AES-256-GCM (encryption at rest) và chỉ chạy trên máy cục bộ. Đây không phải E2EE.
              </p>
            </div>

            {/* Members + Group Admin Management */}
            <div>
              <div className="mb-2.5 flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Thành viên ({conversation.members.length})
                </h4>
                {isGroupAdmin && (
                  <button
                    type="button"
                    onClick={() => setShowAddMember((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                  >
                    <UserPlusIcon className="h-3.5 w-3.5" />
                    {showAddMember ? 'Đóng' : 'Thêm thành viên'}
                  </button>
                )}
              </div>

              {showAddMember && isGroupAdmin && (
                <div className="mb-3 space-y-2 rounded-xl border border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-950">
                  <div className="relative">
                    <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={memberSearchQuery}
                      onChange={(e) => setMemberSearchQuery(e.target.value)}
                      placeholder="Tìm người dùng để thêm..."
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-2.5 pl-8 text-xs text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </div>
                  {memberSearchResults.length === 0 ? (
                    <p className="py-1.5 text-center text-[11px] text-slate-500">
                      Không có người dùng nào khác để thêm
                    </p>
                  ) : (
                    <ul className="max-h-36 space-y-1 overflow-y-auto">
                      {memberSearchResults.map((u) => (
                        <li
                          key={u.id}
                          className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 hover:bg-slate-100 dark:hover:bg-slate-900"
                        >
                          <span className="truncate text-xs text-slate-800 dark:text-slate-200">
                            {u.displayName}{' '}
                            <span className="text-slate-400">@{u.username}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => void addGroupMembers(conversation.id, [u.id])}
                            className="shrink-0 rounded-md bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-blue-700"
                          >
                            Thêm
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <ul className="space-y-1.5">
                {conversation.members.map((member) => (
                  <li
                    key={member.id}
                    className="flex items-center gap-2.5 rounded-xl bg-white px-3 py-2 ring-1 ring-slate-200/80 dark:bg-slate-950/60 dark:ring-slate-800"
                  >
                    <Avatar
                      name={member.displayName}
                      seed={member.id}
                      avatarAttachmentId={member.avatarAttachmentId}
                      size="sm"
                      isOnline={member.isOnline}
                      isSystem={member.isSystem}
                      ringClass="ring-white dark:ring-slate-950"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-xs font-medium text-slate-900 dark:text-slate-100">
                          {member.displayName}
                          {member.id === currentUser.id ? ' (Bạn)' : ''}
                        </p>
                        {isGroup && member.role === 'admin' && (
                          <span className="shrink-0 rounded bg-blue-600/10 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
                            Admin
                          </span>
                        )}
                      </div>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {formatLastSeen(member.isOnline, member.lastSeenAt, member.isSystem)}
                      </p>
                    </div>
                    {isGroupAdmin && member.id !== currentUser.id && (
                      <button
                        type="button"
                        onClick={() => void removeGroupMember(conversation.id, member.id)}
                        className="shrink-0 rounded-md px-2 py-1 text-[11px] font-medium text-red-600 transition hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/60"
                      >
                        Xóa
                      </button>
                    )}
                  </li>
                ))}
              </ul>

              {isGroup && (
                <div className="mt-3">
                  {confirmLeaveGroup ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
                      <span>Rời nhóm này?</span>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => void removeGroupMember(conversation.id, currentUser.id)}
                          className="rounded-md bg-red-600 px-2.5 py-1 font-semibold text-white hover:bg-red-700"
                        >
                          Rời nhóm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmLeaveGroup(false)}
                          className="px-1.5 underline"
                        >
                          Hủy
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmLeaveGroup(true)}
                      className="w-full rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-600 transition hover:bg-red-50 dark:border-red-900/50 dark:bg-slate-950 dark:text-red-400 dark:hover:bg-red-950/40"
                    >
                      Rời khỏi nhóm
                    </button>
                  )}
                </div>
              )}
            </div>
          </>
        ) : (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Chọn một cuộc trò chuyện để xem thông tin chi tiết và danh sách thành viên.
          </p>
        )}

        {/* Current user profile & avatar & session controls */}
        <div className="border-t border-slate-200 pt-5 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Tài khoản của bạn
            </h4>
            {!editingName && (
              <button
                type="button"
                onClick={() => {
                  setNextDisplayName(currentUser.displayName);
                  setProfileFeedback(null);
                  setEditingName(true);
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                <EditIcon className="h-3.5 w-3.5" />
                Đổi tên
              </button>
            )}
          </div>

          <input
            ref={avatarInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={handleAvatarSelect}
            className="hidden"
          />

          <div className="mt-2.5 flex items-center gap-3 rounded-xl bg-white px-3 py-2.5 ring-1 ring-slate-200/80 dark:bg-slate-950/60 dark:ring-slate-800">
            <Avatar
              name={currentUser.displayName}
              seed={currentUser.id}
              avatarAttachmentId={currentUser.avatarAttachmentId}
              size="md"
              ringClass="ring-white dark:ring-slate-950"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                {currentUser.displayName}
              </p>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                @{currentUser.username}
              </p>
            </div>
            <button
              type="button"
              disabled={uploadingAvatar}
              onClick={() => avatarInputRef.current?.click()}
              title="Đổi ảnh đại diện (PNG, JPG, WEBP, GIF tối đa 2 MB)"
              aria-label="Đổi ảnh đại diện"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <CameraIcon className="h-3.5 w-3.5" />
              {uploadingAvatar ? 'Đang tải...' : 'Đổi ảnh'}
            </button>
          </div>

          {editingName && (
            <form onSubmit={handleSaveDisplayName} className="mt-2.5 space-y-2">
              <input
                type="text"
                value={nextDisplayName}
                onChange={(e) => setNextDisplayName(e.target.value)}
                maxLength={50}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={savingName}
                  className="flex-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:opacity-60"
                >
                  {savingName ? 'Đang lưu...' : 'Lưu tên'}
                </button>
                <button
                  type="button"
                  onClick={() => setEditingName(false)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Hủy
                </button>
              </div>
            </form>
          )}

          {profileFeedback && (
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">{profileFeedback}</p>
          )}

          <div className="mt-4 space-y-2">
            <button
              type="button"
              onClick={() => void handleLogout(false)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Đăng xuất phiên này
            </button>
            <button
              type="button"
              onClick={() => void handleLogout(true)}
              className="w-full rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 transition hover:bg-red-100 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300 dark:hover:bg-red-950/70"
            >
              Đăng xuất mọi thiết bị
            </button>
          </div>

          {/* Delete account & all user data */}
          <div className="mt-5 border-t border-slate-200 pt-4 dark:border-slate-800">
            {!showDeleteAccount ? (
              <button
                type="button"
                onClick={() => {
                  setDeletePassword('');
                  setDeleteError(null);
                  setShowDeleteAccount(true);
                }}
                className="w-full rounded-xl px-3 py-2 text-xs font-medium text-red-600 transition hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
              >
                Xóa tài khoản và toàn bộ dữ liệu...
              </button>
            ) : (
              <form
                onSubmit={handleDeleteAccount}
                className="space-y-2.5 rounded-xl border border-red-200 bg-red-50/70 p-3 dark:border-red-900/60 dark:bg-red-950/30"
              >
                <p className="text-xs font-semibold text-red-700 dark:text-red-300">
                  Xác nhận xóa tài khoản vĩnh viễn
                </p>
                <p className="text-[11px] leading-relaxed text-red-700/90 dark:text-red-300/90">
                  Toàn bộ tin nhắn, tệp đính kèm, ảnh đại diện và phiên đăng nhập của bạn sẽ bị xóa.
                  Thao tác này không thể hoàn tác.
                </p>
                <input
                  type="password"
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  placeholder="Nhập mật khẩu hiện tại để xác nhận"
                  autoComplete="current-password"
                  className="w-full rounded-lg border border-red-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-red-500 dark:border-red-800 dark:bg-slate-950 dark:text-slate-100"
                />
                {deleteError && (
                  <p className="text-[11px] font-medium text-red-600 dark:text-red-400">
                    {deleteError}
                  </p>
                )}
                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={deletingAccount}
                    className="flex-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-red-700 disabled:opacity-60"
                  >
                    {deletingAccount ? 'Đang xóa...' : 'Xóa vĩnh viễn'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDeleteAccount(false)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    Hủy
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
