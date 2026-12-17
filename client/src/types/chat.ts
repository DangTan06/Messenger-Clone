export type MessageStatus = 'sent' | 'delivered' | 'read';

export interface ConversationMemberDTO {
  id: string;
  username: string;
  displayName: string;
  avatarAttachmentId: string | null;
  role: 'admin' | 'member';
  isSystem: boolean;
  isOnline: boolean;
  lastSeenAt: number | null;
  joinedAt: number;
}

export interface ConversationLastMessageDTO {
  id: string;
  senderId: string;
  senderDisplayName: string;
  type: 'text' | 'image' | 'file' | 'ai';
  content: string | null;
  isRecalled: boolean;
  createdAt: number;
}

export interface ConversationDTO {
  id: string;
  type: 'direct' | 'group' | 'ai';
  name: string | null;
  createdBy: string;
  lastMessageAt: number | null;
  createdAt: number;
  updatedAt: number;
  members: ConversationMemberDTO[];
  lastMessage: ConversationLastMessageDTO | null;
  unreadCount: number;
}

export interface MessageSenderDTO {
  id: string;
  username: string;
  displayName: string;
  avatarAttachmentId: string | null;
  isSystem: boolean;
}

export interface MessageReactionDTO {
  emoji: string;
  userIds: string[];
}

export interface AttachmentMetadataDTO {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
}

export interface ReplyPreviewDTO {
  id: string;
  senderId: string;
  senderDisplayName: string;
  type: 'text' | 'image' | 'file' | 'ai';
  content: string | null;
  isRecalled: boolean;
  hasAttachment: boolean;
}

export interface MessageDTO {
  id: string;
  conversationId: string;
  senderId: string;
  sender: MessageSenderDTO;
  clientMessageId: string | null;
  type: 'text' | 'image' | 'file' | 'ai';
  content: string | null;
  replyToMessageId: string | null;
  replyTo: ReplyPreviewDTO | null;
  attachments: AttachmentMetadataDTO[];
  isRecalled: boolean;
  recalledAt: number | null;
  status: MessageStatus;
  reactions: MessageReactionDTO[];
  createdAt: number;
  updatedAt: number;
}

export interface ClientMessage extends MessageDTO {
  optimisticState?: 'sending' | 'failed';
  errorMessage?: string;
}

export interface UserSearchResultDTO {
  id: string;
  username: string;
  displayName: string;
  avatarAttachmentId: string | null;
  isOnline: boolean;
  lastSeenAt: number | null;
}
