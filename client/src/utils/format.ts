import type { ConversationDTO, ConversationMemberDTO } from '../types/chat';

export function getConversationPeer(
  conversation: ConversationDTO,
  currentUserId: string
): ConversationMemberDTO | null {
  if (conversation.type === 'group') return null;
  return conversation.members.find((m) => m.id !== currentUserId) ?? conversation.members[0] ?? null;
}

export function getConversationTitle(
  conversation: ConversationDTO,
  currentUserId: string
): string {
  if (conversation.type === 'ai') {
    return conversation.name || 'AI Assistant';
  }
  if (conversation.type === 'group') {
    return conversation.name || 'Nhóm trò chuyện';
  }
  const peer = getConversationPeer(conversation, currentUserId);
  return peer?.displayName || 'Người dùng';
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]!.charAt(0)}${parts[parts.length - 1]!.charAt(0)}`.toUpperCase();
}

export function formatConversationTime(timestamp: number | null): string {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  const now = new Date();
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isSameDay) {
    return date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  }

  const diffDays = Math.floor((now.getTime() - date.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays < 7) {
    return date.toLocaleDateString('vi-VN', { weekday: 'short' });
  }
  return date.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
}

export function formatMessageTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateDivider(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isToday) return 'Hôm nay';

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return 'Hôm qua';

  return date.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export function formatLastSeen(isOnline: boolean, lastSeenAt: number | null, isSystem = false): string {
  if (isSystem) return 'Trợ lý AI nội bộ';
  if (isOnline) return 'Đang hoạt động';
  if (!lastSeenAt) return 'Ngoại tuyến';

  const diffMs = Math.max(0, Date.now() - lastSeenAt);
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return 'Hoạt động vừa xong';
  if (diffMin < 60) return `Hoạt động ${diffMin} phút trước`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `Hoạt động ${diffHours} giờ trước`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `Hoạt động ${diffDays} ngày trước`;
  return `Hoạt động ngày ${new Date(lastSeenAt).toLocaleDateString('vi-VN')}`;
}

export type TextSegment =
  | { kind: 'text'; value: string }
  | { kind: 'link'; value: string; href: string };

const HTTP_URL_REGEX = /(https?:\/\/[^\s<>"']+)/gi;

/**
 * Safely splits plain message text into text and http/https link segments.
 * Only http: and https: protocols are recognized to prevent XSS.
 */
export function parseSafeMessageSegments(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(HTTP_URL_REGEX)) {
    const rawUrl = match[0];
    const index = match.index ?? 0;

    if (index > lastIndex) {
      segments.push({ kind: 'text', value: text.slice(lastIndex, index) });
    }

    // Trim trailing sentence punctuation so URLs stay clean
    let cleanUrl = rawUrl;
    let trailing = '';
    while (cleanUrl.length > 0 && /[.,!?;:)]$/.test(cleanUrl)) {
      trailing = cleanUrl.slice(-1) + trailing;
      cleanUrl = cleanUrl.slice(0, -1);
    }

    let validHref: string | null = null;
    try {
      const parsed = new URL(cleanUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        validHref = parsed.href;
      }
    } catch {
      validHref = null;
    }

    if (validHref) {
      segments.push({ kind: 'link', value: cleanUrl, href: validHref });
      if (trailing) {
        segments.push({ kind: 'text', value: trailing });
      }
    } else {
      segments.push({ kind: 'text', value: rawUrl });
    }

    lastIndex = index + rawUrl.length;
  }

  if (lastIndex < text.length) {
    segments.push({ kind: 'text', value: text.slice(lastIndex) });
  }

  return segments;
}
