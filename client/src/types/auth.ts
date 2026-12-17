export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  avatarAttachmentId: string | null;
  lastSeenAt: number | null;
  createdAt: number;
}

export interface AuthResponse {
  accessToken: string;
  accessTokenExpiresIn: number;
  user: PublicUser;
}

export interface ApiErrorPayload {
  error?: string;
  code?: string;
}
