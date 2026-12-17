import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { downloadAuthenticatedAttachment, formatFileSize } from '../api/media';
import { useAuthStore } from '../stores/authStore';
import { useChatStore, type TypingUser } from '../stores/chatStore';
import type { ClientMessage, ConversationDTO } from '../types/chat';
import {
  formatDateDivider,
  formatLastSeen,
  formatMessageTime,
  getConversationPeer,
  getConversationTitle,
  parseSafeMessageSegments,
} from '../utils/format';
import { Avatar } from './Avatar';
import {
  ArrowLeftIcon,
  CheckIcon,
  CloseIcon,
  DoubleCheckIcon,
  DownloadIcon,
  FileDocIcon,
  InfoIcon,
  MessageEmptyIcon,
  PaperclipIcon,
  ReplyIcon,
  SendIcon,
  SmileIcon,
  UndoIcon,
  WifiOffIcon,
} from './Icons';
import { SecureImage } from './SecureImage';

interface ChatThreadProps {
  conversation: ConversationDTO | null;
  showInfoPanel: boolean;
  onToggleInfoPanel: () => void;
  onBackMobile: () => void;
}

const MAX_MESSAGE_LENGTH = 2000;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const ALLOWED_ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.pdf,.txt,.zip,.docx,.xlsx';
const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥', '🎉'];
const COMPOSER_EMOJIS = [
  '😀', '😂', '😊', '🥰', '😎', '🤔', '😅', '😢',
  '👍', '👎', '👏', '🙏', '❤️', '🔥', '🎉', '✨',
  '✅', '⚡', '📌', '📎', '💡', '🚀', '🤝', '👋',
];

const EMPTY_MESSAGES: ClientMessage[] = [];
const EMPTY_TYPERS: TypingUser[] = [];
const EMPTY_SUGGESTIONS: string[] = [];
const AI_STARTER_PROMPTS = [
  'Làm sao để tạo nhóm chat mới?',
  'Cách gửi ảnh hoặc tệp đính kèm?',
  'Làm sao thu hồi tin nhắn đã gửi?',
  'Bây giờ là mấy giờ?',
];

function isSameCalendarDay(a: number, b: number): boolean {
  const da = new Date(a);
  const db = new Date(b);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

function renderMessageStatus(msg: ClientMessage) {
  if (msg.optimisticState === 'sending') {
    return <span className="text-[11px] text-blue-100">Đang gửi</span>;
  }
  if (msg.optimisticState === 'failed') {
    return <span className="text-[11px] text-red-200">Lỗi gửi</span>;
  }
  if (msg.status === 'read') {
    return (
      <span className="inline-flex items-center gap-0.5 text-[11px] text-blue-100" title="Đã xem">
        <DoubleCheckIcon className="h-3.5 w-3.5 text-white" />
        Đã xem
      </span>
    );
  }
  if (msg.status === 'delivered') {
    return (
      <span className="inline-flex items-center gap-0.5 text-[11px] text-blue-100" title="Đã nhận">
        <DoubleCheckIcon className="h-3.5 w-3.5 text-blue-200" />
        Đã nhận
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-0.5 text-[11px] text-blue-100" title="Đã gửi">
      <CheckIcon className="h-3.5 w-3.5 text-blue-200" />
      Đã gửi
    </span>
  );
}

function SafeMessageText({ text, isMine }: { text: string; isMine: boolean }) {
  const segments = parseSafeMessageSegments(text);
  return (
    <p className="whitespace-pre-wrap break-words text-[14.5px] leading-relaxed">
      {segments.map((seg, idx) =>
        seg.kind === 'link' ? (
          <a
            key={idx}
            href={seg.href}
            target="_blank"
            rel="noopener noreferrer"
            className={
              isMine
                ? 'underline decoration-blue-200 underline-offset-2 hover:text-blue-50'
                : 'text-blue-600 underline decoration-blue-400 underline-offset-2 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300'
            }
          >
            {seg.value}
          </a>
        ) : (
          <span key={idx}>{seg.value}</span>
        )
      )}
    </p>
  );
}

export function ChatThread({
  conversation,
  showInfoPanel,
  onToggleInfoPanel,
  onBackMobile,
}: ChatThreadProps) {
  const currentUser = useAuthStore((s) => s.user);
  const convId = conversation?.id ?? null;

  const messages = useChatStore((s) =>
    convId ? (s.messagesByConv[convId] ?? EMPTY_MESSAGES) : EMPTY_MESSAGES
  );
  const typingUsers = useChatStore((s) =>
    convId ? (s.typingByConv[convId] ?? EMPTY_TYPERS) : EMPTY_TYPERS
  );
  const aiStream = useChatStore((s) => (convId ? (s.aiStreamByConv[convId] ?? null) : null));
  const aiSuggestions = useChatStore((s) =>
    convId ? (s.aiSuggestionsByConv[convId] ?? EMPTY_SUGGESTIONS) : EMPTY_SUGGESTIONS
  );
  const aiError = useChatStore((s) => (convId ? (s.aiErrorByConv[convId] ?? null) : null));
  const clearAiError = useChatStore((s) => s.clearAiError);
  const hasMore = useChatStore((s) => (convId ? Boolean(s.hasMoreByConv[convId]) : false));
  const isLoading = useChatStore((s) =>
    convId ? Boolean(s.loadingMessagesByConv[convId]) : false
  );
  const isLoadingOlder = useChatStore((s) =>
    convId ? Boolean(s.loadingOlderByConv[convId]) : false
  );
  const socketStatus = useChatStore((s) => s.socketStatus);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const sendAttachmentMessage = useChatStore((s) => s.sendAttachmentMessage);
  const retryFailedMessage = useChatStore((s) => s.retryFailedMessage);
  const toggleReaction = useChatStore((s) => s.toggleReaction);
  const recallMessage = useChatStore((s) => s.recallMessage);
  const loadOlderMessages = useChatStore((s) => s.loadOlderMessages);
  const emitTypingStart = useChatStore((s) => s.emitTypingStart);
  const emitTypingStop = useChatStore((s) => s.emitTypingStop);
  const setError = useChatStore((s) => s.setError);

  const [draft, setDraft] = useState('');
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [replyingTo, setReplyingTo] = useState<ClientMessage | null>(null);
  const [openReactionMsgId, setOpenReactionMsgId] = useState<string | null>(null);
  const [confirmRecallMsgId, setConfirmRecallMsgId] = useState<string | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevScrollHeightRef = useRef<number | null>(null);
  const lastConvIdRef = useRef<string | null>(null);
  const lastMessageIdRef = useRef<string | null>(null);

  // Typing throttle refs
  const isTypingRef = useRef(false);
  const lastTypingEmitRef = useRef(0);
  const typingStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function stopTypingSignal(targetConvId: string | null) {
    if (typingStopTimerRef.current) {
      clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = null;
    }
    if (isTypingRef.current && targetConvId) {
      isTypingRef.current = false;
      emitTypingStop(targetConvId);
    }
  }

  useEffect(() => {
    setDraft('');
    setPendingFile(null);
    setReplyingTo(null);
    setOpenReactionMsgId(null);
    setConfirmRecallMsgId(null);
    setShowEmojiPicker(false);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    return () => {
      stopTypingSignal(convId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convId]);

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !convId) return;

    if (prevScrollHeightRef.current !== null) {
      const diff = container.scrollHeight - prevScrollHeightRef.current;
      container.scrollTop = diff;
      prevScrollHeightRef.current = null;
      return;
    }

    const latestMsg = messages[messages.length - 1];
    const switchedConv = lastConvIdRef.current !== convId;
    const hasNewLatest = latestMsg && latestMsg.id !== lastMessageIdRef.current;

    if (switchedConv) {
      container.scrollTop = container.scrollHeight;
    } else if (hasNewLatest) {
      const distanceFromBottom =
        container.scrollHeight - container.scrollTop - container.clientHeight;
      const isMine = latestMsg.senderId === currentUser?.id;
      if (isMine || distanceFromBottom < 180) {
        container.scrollTop = container.scrollHeight;
      }
    }

    lastConvIdRef.current = convId;
    lastMessageIdRef.current = latestMsg?.id ?? null;
  }, [convId, messages, currentUser?.id]);

  // Keep streaming AI response scrolled smoothly into view
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !aiStream) return;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distanceFromBottom < 220) {
      container.scrollTop = container.scrollHeight;
    }
  }, [aiStream]);

  function handleLoadOlder() {
    if (!convId || !hasMore || isLoadingOlder) return;
    const container = scrollContainerRef.current;
    if (container) {
      prevScrollHeightRef.current = container.scrollHeight;
    }
    void loadOlderMessages(convId);
  }

  function handleScroll() {
    const container = scrollContainerRef.current;
    if (!container || !convId || !hasMore || isLoadingOlder) return;
    if (container.scrollTop < 72) {
      handleLoadOlder();
    }
  }

  function autoResizeTextarea(el: HTMLTextAreaElement) {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }

  function handleDraftChange(value: string, el?: HTMLTextAreaElement) {
    setDraft(value);
    if (el) autoResizeTextarea(el);

    if (!convId || conversation?.type === 'ai') return;
    const now = Date.now();
    if (value.trim().length > 0) {
      if (!isTypingRef.current || now - lastTypingEmitRef.current > 2000) {
        isTypingRef.current = true;
        lastTypingEmitRef.current = now;
        emitTypingStart(convId);
      }
      if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = setTimeout(() => {
        stopTypingSignal(convId);
      }, 2500);
    } else {
      stopTypingSignal(convId);
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setError('Tệp đính kèm vượt quá giới hạn tối đa 10 MB.');
      return;
    }
    setPendingFile(file);
  }

  async function submitDraft() {
    if (!convId || isUploading) return;
    const trimmed = draft.trim();
    if (!pendingFile && (!trimmed || trimmed.length > MAX_MESSAGE_LENGTH)) return;

    stopTypingSignal(convId);
    setShowEmojiPicker(false);

    const replyId = replyingTo?.id ?? null;

    if (pendingFile) {
      setIsUploading(true);
      try {
        const ok = await sendAttachmentMessage(convId, {
          content: trimmed,
          file: pendingFile,
          replyToMessageId: replyId,
        });
        if (ok) {
          setPendingFile(null);
          setDraft('');
          setReplyingTo(null);
          if (textareaRef.current) textareaRef.current.style.height = 'auto';
        }
      } finally {
        setIsUploading(false);
      }
      return;
    }

    setDraft('');
    setReplyingTo(null);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    void sendMessage(convId, trimmed, replyId);
  }

  function handleFormSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void submitDraft();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitDraft();
    }
  }

  function insertEmoji(emoji: string) {
    const next = `${draft}${emoji}`;
    handleDraftChange(next);
    textareaRef.current?.focus();
  }

  if (!currentUser) return null;

  if (!conversation) {
    return (
      <section className="flex h-full flex-1 flex-col items-center justify-center bg-white px-6 text-center dark:bg-slate-950">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-500 dark:bg-slate-900 dark:text-slate-400">
          <MessageEmptyIcon className="h-7 w-7" />
        </div>
        <h2 className="mt-4 text-base font-semibold text-slate-900 dark:text-slate-100">
          Chọn một cuộc trò chuyện để bắt đầu
        </h2>
        <p className="mt-1.5 max-w-sm text-sm text-slate-500 dark:text-slate-400">
          Chọn hội thoại ở cột bên trái hoặc bấm nút{' '}
          <strong className="font-medium text-slate-700 dark:text-slate-300">Tin nhắn mới</strong>{' '}
          / <strong className="font-medium text-slate-700 dark:text-slate-300">Tạo nhóm mới</strong>{' '}
          để trò chuyện realtime.
        </p>
      </section>
    );
  }

  const title = getConversationTitle(conversation, currentUser.id);
  const peer = getConversationPeer(conversation, currentUser.id);
  const isSystem = conversation.type === 'ai' || Boolean(peer?.isSystem);
  const isGroup = conversation.type === 'group';
  const isOnline = isSystem ? true : Boolean(peer?.isOnline);
  const statusSubtitle = isGroup
    ? `${conversation.members.length} thành viên`
    : formatLastSeen(isOnline, peer?.lastSeenAt ?? null, isSystem);

  const remainingChars = MAX_MESSAGE_LENGTH - draft.length;
  const canSubmit =
    !isUploading &&
    (Boolean(pendingFile) || (draft.trim().length > 0 && draft.trim().length <= MAX_MESSAGE_LENGTH));

  const typingText =
    typingUsers.length === 1
      ? `${typingUsers[0]!.displayName} đang nhập...`
      : typingUsers.length === 2
        ? `${typingUsers[0]!.displayName} và ${typingUsers[1]!.displayName} đang nhập...`
        : typingUsers.length > 2
          ? `${typingUsers[0]!.displayName} và ${typingUsers.length - 1} người khác đang nhập...`
          : null;

  return (
    <section className="flex h-full min-w-0 flex-1 flex-col bg-white dark:bg-slate-950">
      {/* Header */}
      <header className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onBackMobile}
            aria-label="Quay lại danh sách hội thoại"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-100 md:hidden dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <ArrowLeftIcon className="h-5 w-5" />
          </button>

          <Avatar
            name={title}
            seed={peer?.id ?? conversation.id}
            avatarAttachmentId={peer?.avatarAttachmentId ?? null}
            isOnline={isOnline}
            isSystem={isSystem}
            isGroup={isGroup}
            ringClass="ring-white dark:ring-slate-950"
          />

          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
              {title}
            </h2>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">{statusSubtitle}</p>
          </div>
        </div>

        <button
          type="button"
          onClick={onToggleInfoPanel}
          aria-pressed={showInfoPanel}
          title="Thông tin hội thoại"
          aria-label="Bật hoặc tắt cột thông tin hội thoại"
          className={`flex h-9 w-9 items-center justify-center rounded-lg transition ${
            showInfoPanel
              ? 'bg-blue-600/10 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
          }`}
        >
          <InfoIcon className="h-5 w-5" />
        </button>
      </header>

      {/* Realtime connection banner */}
      {socketStatus === 'reconnecting' && (
        <div
          role="status"
          className="flex items-center justify-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs font-medium text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/60 dark:text-amber-200"
        >
          <WifiOffIcon className="h-3.5 w-3.5" />
          Đang kết nối lại với máy chủ realtime...
        </div>
      )}

      {/* Messages area */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="chat-scroll flex-1 overflow-y-auto px-4 py-4 sm:px-6"
      >
        {isLoading ? (
          <div className="mx-auto max-w-3xl space-y-4 py-2">
            {[false, true, false, true, true].map((alignRight, idx) => (
              <div
                key={idx}
                className={`flex ${alignRight ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`h-11 animate-pulse rounded-2xl ${
                    alignRight
                      ? 'w-52 bg-blue-100 dark:bg-blue-950/60'
                      : 'w-64 bg-slate-100 dark:bg-slate-800'
                  }`}
                />
              </div>
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center py-12 text-center">
            <Avatar
              name={title}
              seed={peer?.id ?? conversation.id}
              avatarAttachmentId={peer?.avatarAttachmentId ?? null}
              size="lg"
              isOnline={isOnline}
              isSystem={isSystem}
              isGroup={isGroup}
              ringClass="ring-white dark:ring-slate-950"
            />
            <h3 className="mt-4 text-base font-semibold text-slate-900 dark:text-slate-100">
              {title}
            </h3>
            <p className="mt-1 max-w-sm text-sm text-slate-500 dark:text-slate-400">
              {conversation.type === 'ai'
                ? 'Trợ lý AI nội bộ giúp bạn hướng dẫn sử dụng các tính năng của Messener Fake — chạy hoàn toàn trên máy của bạn.'
                : 'Hãy gửi tin nhắn, hình ảnh hoặc tệp đính kèm đầu tiên để bắt đầu cuộc trò chuyện.'}
            </p>
            {conversation.type === 'ai' && (
              <div className="mt-5 flex max-w-md flex-wrap justify-center gap-2">
                {AI_STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void sendMessage(conversation.id, prompt)}
                    className="rounded-full border border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs font-medium text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:bg-blue-950/50 dark:hover:text-blue-300"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-1">
            {hasMore && (
              <div className="mb-3 flex justify-center">
                <button
                  type="button"
                  disabled={isLoadingOlder}
                  onClick={handleLoadOlder}
                  className="rounded-full border border-slate-200 bg-slate-50 px-3.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-100 disabled:opacity-60 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  {isLoadingOlder ? 'Đang tải tin cũ...' : 'Tải tin nhắn cũ hơn'}
                </button>
              </div>
            )}

            {messages.map((msg, index) => {
              const prev = index > 0 ? messages[index - 1] : null;
              const next = index < messages.length - 1 ? messages[index + 1] : null;
              const isMine = msg.senderId === currentUser.id;
              const showDateDivider = !prev || !isSameCalendarDay(prev.createdAt, msg.createdAt);
              const groupedWithPrev =
                !showDateDivider &&
                prev?.senderId === msg.senderId &&
                msg.createdAt - prev.createdAt < 3 * 60 * 1000;
              const groupedWithNext =
                Boolean(next) &&
                isSameCalendarDay(msg.createdAt, next!.createdAt) &&
                next!.senderId === msg.senderId &&
                next!.createdAt - msg.createdAt < 3 * 60 * 1000;

              const isLatestOutgoing =
                isMine &&
                (index === messages.length - 1 ||
                  msg.optimisticState === 'sending' ||
                  msg.optimisticState === 'failed');

              const canInteract = !msg.isRecalled && !msg.optimisticState;

              return (
                <div key={msg.id}>
                  {showDateDivider && (
                    <div className="my-4 flex items-center justify-center">
                      <span className="rounded-full bg-slate-100 px-3 py-0.5 text-[11px] font-medium text-slate-500 dark:bg-slate-900 dark:text-slate-400">
                        {formatDateDivider(msg.createdAt)}
                      </span>
                    </div>
                  )}

                  <div
                    className={`group/msg flex items-end gap-2 ${isMine ? 'justify-end' : 'justify-start'} ${
                      groupedWithPrev ? 'mt-0.5' : 'mt-2.5'
                    }`}
                  >
                    {!isMine && (
                      <div className="w-8 shrink-0">
                        {!groupedWithNext && (
                          <Avatar
                            name={msg.sender.displayName}
                            seed={msg.sender.id}
                            avatarAttachmentId={msg.sender.avatarAttachmentId}
                            size="sm"
                            isSystem={msg.sender.isSystem}
                            ringClass="ring-white dark:ring-slate-950"
                          />
                        )}
                      </div>
                    )}

                    <div
                      className={`flex max-w-[82%] flex-col sm:max-w-[72%] ${
                        isMine ? 'items-end' : 'items-start'
                      }`}
                    >
                      {!isMine && !groupedWithPrev && isGroup && (
                        <span className="mb-1 ml-1 text-xs font-medium text-slate-500 dark:text-slate-400">
                          {msg.sender.displayName}
                        </span>
                      )}

                      <div
                        className={`flex items-center gap-1.5 ${
                          isMine ? 'flex-row-reverse' : 'flex-row'
                        }`}
                      >
                        {/* Message bubble */}
                        <div
                          className={`rounded-2xl px-3.5 py-2 shadow-2xs ${
                            msg.isRecalled
                              ? 'border border-slate-200 bg-transparent italic text-slate-500 dark:border-slate-800 dark:text-slate-400'
                              : isMine
                                ? `bg-blue-600 text-white ${
                                    msg.optimisticState === 'sending' ? 'opacity-80' : ''
                                  } ${msg.optimisticState === 'failed' ? 'bg-red-600' : ''}`
                                : 'bg-slate-100 text-slate-900 dark:bg-slate-800/95 dark:text-slate-100'
                          }`}
                        >
                          {/* Replied message quote */}
                          {!msg.isRecalled && msg.replyTo && (
                            <div
                              className={`mb-2 rounded-xl px-2.5 py-1.5 text-xs ${
                                isMine
                                  ? 'bg-blue-700/60 text-blue-50'
                                  : 'bg-slate-200/80 text-slate-700 dark:bg-slate-900/70 dark:text-slate-300'
                              }`}
                            >
                              <p className="font-semibold">{msg.replyTo.senderDisplayName}</p>
                              <p className="truncate opacity-90">
                                {msg.replyTo.isRecalled
                                  ? 'Tin nhắn đã được thu hồi'
                                  : msg.replyTo.content ||
                                    (msg.replyTo.hasAttachment ? '[Tệp đính kèm]' : '')}
                              </p>
                            </div>
                          )}

                          {msg.isRecalled ? (
                            <p className="text-sm">Tin nhắn đã được thu hồi</p>
                          ) : (
                            <div className="space-y-2">
                              {/* Attachments */}
                              {msg.attachments.map((att) =>
                                att.isImage ? (
                                  <SecureImage
                                    key={att.id}
                                    attachmentId={att.id}
                                    originalName={att.originalName}
                                    isMine={isMine}
                                  />
                                ) : (
                                  <div
                                    key={att.id}
                                    className={`flex items-center gap-2.5 rounded-xl px-3 py-2 ${
                                      isMine
                                        ? 'bg-blue-700/60 text-white'
                                        : 'bg-white text-slate-800 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-100 dark:ring-slate-700'
                                    }`}
                                  >
                                    <FileDocIcon className="h-5 w-5 shrink-0 opacity-85" />
                                    <div className="min-w-0 flex-1">
                                      <p className="truncate text-xs font-medium">
                                        {att.originalName}
                                      </p>
                                      <p
                                        className={`text-[11px] tabular-nums ${
                                          isMine
                                            ? 'text-blue-100'
                                            : 'text-slate-500 dark:text-slate-400'
                                        }`}
                                      >
                                        {formatFileSize(att.sizeBytes)}
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void downloadAuthenticatedAttachment(
                                          att.id,
                                          att.originalName
                                        )
                                      }
                                      title="Tải tệp xuống"
                                      aria-label={`Tải tệp ${att.originalName}`}
                                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition ${
                                        isMine
                                          ? 'bg-blue-800/70 text-white hover:bg-blue-800'
                                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
                                      }`}
                                    >
                                      <DownloadIcon className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                )
                              )}

                              {/* Text content */}
                              {msg.content && (
                                <SafeMessageText text={msg.content} isMine={isMine} />
                              )}
                            </div>
                          )}

                          <div
                            className={`mt-1 flex items-center justify-end gap-1.5 text-[11px] tabular-nums ${
                              msg.isRecalled
                                ? 'text-slate-400'
                                : isMine
                                  ? 'text-blue-100'
                                  : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            <span>{formatMessageTime(msg.createdAt)}</span>
                            {isLatestOutgoing && !msg.isRecalled && renderMessageStatus(msg)}
                          </div>
                        </div>

                        {/* Hover/Focus message actions */}
                        {canInteract && (
                          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover/msg:opacity-100 group-focus-within/msg:opacity-100">
                            <button
                              type="button"
                              onClick={() => {
                                setOpenReactionMsgId((prevId) =>
                                  prevId === msg.id ? null : msg.id
                                );
                                setConfirmRecallMsgId(null);
                              }}
                              title="Thả cảm xúc"
                              aria-label="Thả cảm xúc"
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                            >
                              <SmileIcon className="h-4 w-4" />
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setReplyingTo(msg);
                                setOpenReactionMsgId(null);
                                textareaRef.current?.focus();
                              }}
                              title="Trả lời tin nhắn"
                              aria-label="Trả lời tin nhắn"
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                            >
                              <ReplyIcon className="h-4 w-4" />
                            </button>

                            {isMine && (
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmRecallMsgId((prevId) =>
                                    prevId === msg.id ? null : msg.id
                                  );
                                  setOpenReactionMsgId(null);
                                }}
                                title="Thu hồi tin nhắn"
                                aria-label="Thu hồi tin nhắn"
                                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                              >
                                <UndoIcon className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Inline reaction picker bar */}
                      {openReactionMsgId === msg.id && (
                        <div className="mt-1 inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-1 shadow-sm dark:border-slate-700 dark:bg-slate-900">
                          {QUICK_REACTIONS.map((emoji) => (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => {
                                setOpenReactionMsgId(null);
                                void toggleReaction(msg.id, emoji);
                              }}
                              className="flex h-7 w-7 items-center justify-center rounded-full text-base transition hover:scale-110 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              {emoji}
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Inline recall confirmation */}
                      {confirmRecallMsgId === msg.id && (
                        <div className="mt-1 inline-flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-200">
                          <span>Thu hồi và xóa vĩnh viễn nội dung?</span>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmRecallMsgId(null);
                              void recallMessage(msg.id);
                            }}
                            className="rounded-md bg-red-600 px-2 py-0.5 font-semibold text-white hover:bg-red-700"
                          >
                            Thu hồi
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRecallMsgId(null)}
                            className="font-medium underline"
                          >
                            Hủy
                          </button>
                        </div>
                      )}

                      {/* Reaction chips */}
                      {!msg.isRecalled && msg.reactions.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {msg.reactions.map((r) => {
                            const reactedByMe = r.userIds.includes(currentUser.id);
                            return (
                              <button
                                key={r.emoji}
                                type="button"
                                onClick={() => void toggleReaction(msg.id, r.emoji)}
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition ${
                                  reactedByMe
                                    ? 'border-blue-300 bg-blue-50 font-semibold text-blue-700 dark:border-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                                }`}
                              >
                                <span>{r.emoji}</span>
                                <span className="tabular-nums">{r.userIds.length}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Optimistic retry error */}
                      {msg.optimisticState === 'failed' && msg.clientMessageId && (
                        <div className="mt-1 flex items-center gap-2 text-xs text-red-600 dark:text-red-400">
                          <span>{msg.errorMessage || 'Không thể gửi tin nhắn'}</span>
                          <button
                            type="button"
                            onClick={() =>
                              void retryFailedMessage(conversation.id, msg.clientMessageId!)
                            }
                            className="font-semibold underline hover:no-underline"
                          >
                            Thử lại
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {/* Live streaming AI Assistant bubble */}
            {aiStream && (
              <div className="mt-2.5 flex items-end gap-2 justify-start">
                <div className="w-8 shrink-0">
                  <Avatar
                    name="AI Assistant"
                    seed="ai-assistant"
                    size="sm"
                    isSystem
                    ringClass="ring-white dark:ring-slate-950"
                  />
                </div>
                <div className="flex max-w-[82%] flex-col items-start sm:max-w-[72%]">
                  <span className="mb-1 ml-1 text-xs font-medium text-blue-600 dark:text-blue-400">
                    AI đang trả lời...
                  </span>
                  <div className="rounded-2xl border border-blue-200/70 bg-blue-50/70 px-3.5 py-2 text-slate-900 shadow-2xs dark:border-blue-900/60 dark:bg-slate-900 dark:text-slate-100">
                    <p className="whitespace-pre-wrap break-words text-[14.5px] leading-relaxed">
                      {aiStream.content}
                      <span
                        aria-hidden="true"
                        className="ml-1 inline-block h-3.5 w-1.5 animate-pulse rounded-xs bg-blue-600 align-middle dark:bg-blue-400"
                      />
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Clickable AI suggestions on fallback / out_of_scope */}
            {!aiStream && aiSuggestions.length > 0 && (
              <div className="mt-3 ml-10 flex flex-wrap gap-1.5">
                {aiSuggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() =>
                      void sendMessage(
                        conversation.id,
                        isGroup ? `@ai ${suggestion}` : suggestion
                      )
                    }
                    className="rounded-full border border-blue-200 bg-blue-50/70 px-3 py-1 text-xs font-medium text-blue-700 transition hover:bg-blue-100 dark:border-blue-800/80 dark:bg-blue-950/50 dark:text-blue-300 dark:hover:bg-blue-950"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* AI error notice (non-blocking) */}
      {aiError && (
        <div
          role="alert"
          className="mx-4 mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-800 sm:mx-6 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
        >
          <span>{aiError}</span>
          <button
            type="button"
            onClick={() => clearAiError(conversation.id)}
            aria-label="Đóng thông báo lỗi AI"
            className="shrink-0 rounded p-0.5 hover:bg-amber-100 dark:hover:bg-amber-900/50"
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Typing indicator */}
      {typingText && (
        <div
          role="status"
          className="px-6 pb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400"
        >
          {typingText}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={handleFormSubmit}
        className="border-t border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-950"
      >
        <div className="mx-auto max-w-3xl space-y-2">
          {/* Reply quote bar */}
          {replyingTo && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900">
              <div className="min-w-0">
                <p className="font-semibold text-slate-700 dark:text-slate-200">
                  Đang trả lời {replyingTo.sender.displayName}
                </p>
                <p className="truncate text-slate-500 dark:text-slate-400">
                  {replyingTo.content ||
                    (replyingTo.attachments[0]
                      ? `[Tệp] ${replyingTo.attachments[0].originalName}`
                      : '')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReplyingTo(null)}
                aria-label="Hủy trả lời"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
              >
                <CloseIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Pending file attachment preview */}
          {pendingFile && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs dark:border-blue-900/60 dark:bg-blue-950/40">
              <div className="flex min-w-0 items-center gap-2">
                <FileDocIcon className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
                <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                  {pendingFile.name}
                </span>
                <span className="shrink-0 tabular-nums text-slate-500 dark:text-slate-400">
                  ({formatFileSize(pendingFile.size)})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPendingFile(null)}
                aria-label="Bỏ tệp đính kèm"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-blue-100 dark:hover:bg-blue-900/60"
              >
                <CloseIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Compact Emoji Picker */}
          {showEmojiPicker && (
            <div className="grid grid-cols-8 gap-1 rounded-xl border border-slate-200 bg-slate-50 p-2 sm:grid-cols-12 dark:border-slate-800 dark:bg-slate-900">
              {COMPOSER_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => insertEmoji(emoji)}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-lg transition hover:bg-white dark:hover:bg-slate-800"
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}

          {/* Main input row */}
          <div className="flex items-end gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept={ALLOWED_ACCEPT}
              onChange={handleFileChange}
              className="hidden"
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
              title="Đính kèm ảnh hoặc tệp (tối đa 10 MB)"
              aria-label="Đính kèm ảnh hoặc tệp"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <PaperclipIcon className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => setShowEmojiPicker((prev) => !prev)}
              title="Chọn biểu tượng cảm xúc"
              aria-label="Chọn biểu tượng cảm xúc"
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition ${
                showEmojiPicker
                  ? 'border-blue-500 bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400'
                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <SmileIcon className="h-4 w-4" />
            </button>

            <div className="relative flex-1">
              <textarea
                ref={textareaRef}
                rows={1}
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value, e.target)}
                onBlur={() => stopTypingSignal(convId)}
                onKeyDown={handleKeyDown}
                maxLength={MAX_MESSAGE_LENGTH}
                placeholder={
                  pendingFile
                    ? 'Thêm chú thích cho tệp (không bắt buộc)...'
                    : isGroup
                      ? `Nhắn tin tới ${title}... (gõ @ai để hỏi Trợ lý AI)`
                      : `Nhắn tin tới ${title}...`
                }
                aria-label={`Nhập tin nhắn tới ${title}`}
                className="chat-scroll block max-h-32 w-full resize-none rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:bg-slate-900"
              />
              {remainingChars <= 200 && (
                <span
                  className={`pointer-events-none absolute right-3 bottom-1.5 text-[11px] tabular-nums ${
                    remainingChars <= 50 ? 'text-red-600 dark:text-red-400' : 'text-slate-400'
                  }`}
                >
                  {remainingChars}
                </span>
              )}
            </div>

            <button
              type="submit"
              disabled={!canSubmit}
              aria-label="Gửi tin nhắn"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-xs transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
            >
              <SendIcon className="h-4 w-4" />
            </button>
          </div>
        </div>
      </form>
    </section>
  );
}
