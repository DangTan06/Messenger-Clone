import crypto from 'node:crypto';

export const CURRENT_ENCRYPTION_VERSION = 1;
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const DERIVED_KEY_LENGTH_BYTES = 32;

const HKDF_SALT = Buffer.from('messenger-local-hkdf-salt:v1', 'utf8');
const MESSAGE_KEY_INFO = Buffer.from('messenger-local:purpose:message:v1', 'utf8');
const ATTACHMENT_KEY_INFO = Buffer.from('messenger-local:purpose:attachment:v1', 'utf8');

export interface EncryptedPayload {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  keyId: string;
  encryptionVersion: number;
}

export interface MessageAadInput {
  messageId: string;
  conversationId: string;
  senderId: string;
  encryptionVersion: number;
}

export interface AttachmentAadInput {
  attachmentId: string;
  uploaderId: string;
  conversationId?: string | null;
  encryptionVersion: number;
}

export class DecryptionError extends Error {
  constructor(message = 'Không thể giải mã hoặc xác thực dữ liệu') {
    super(message);
    this.name = 'DecryptionError';
  }
}

/**
 * Canonical length-prefixed UTF-8 encoding so AAD fields are unambiguous
 * and cannot collide across field boundaries.
 */
function encodeCanonicalAad(parts: string[]): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const utf8 = Buffer.from(part, 'utf8');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(utf8.length, 0);
    chunks.push(lenBuf, utf8);
  }
  return Buffer.concat(chunks);
}

export function buildMessageAad(input: MessageAadInput): Buffer {
  return encodeCanonicalAad([
    'message',
    input.messageId,
    input.conversationId,
    input.senderId,
    String(input.encryptionVersion),
  ]);
}

export function buildAttachmentAad(
  input: AttachmentAadInput,
  field: 'content' | 'original_name'
): Buffer {
  return encodeCanonicalAad([
    'attachment',
    field,
    input.attachmentId,
    input.uploaderId,
    input.conversationId ?? '',
    String(input.encryptionVersion),
  ]);
}

export class CryptoService {
  private readonly messageKey: Buffer;
  private readonly attachmentKey: Buffer;
  public readonly activeKeyId: string;

  constructor(masterKey: Buffer, activeKeyId = 'v1') {
    if (!Buffer.isBuffer(masterKey) || masterKey.length !== 32) {
      throw new Error('Master encryption key phải có đúng 32 bytes');
    }
    this.activeKeyId = activeKeyId;
    this.messageKey = Buffer.from(
      crypto.hkdfSync('sha256', masterKey, HKDF_SALT, MESSAGE_KEY_INFO, DERIVED_KEY_LENGTH_BYTES)
    );
    this.attachmentKey = Buffer.from(
      crypto.hkdfSync('sha256', masterKey, HKDF_SALT, ATTACHMENT_KEY_INFO, DERIVED_KEY_LENGTH_BYTES)
    );
  }

  private encryptBuffer(key: Buffer, plaintext: Buffer, aad: Buffer, encryptionVersion: number): EncryptedPayload {
    const iv = crypto.randomBytes(IV_LENGTH_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      ciphertext,
      iv,
      authTag,
      keyId: this.activeKeyId,
      encryptionVersion,
    };
  }

  private decryptBuffer(
    key: Buffer,
    payload: Pick<EncryptedPayload, 'ciphertext' | 'iv' | 'authTag'>,
    aad: Buffer
  ): Buffer {
    if (
      !Buffer.isBuffer(payload.ciphertext) ||
      !Buffer.isBuffer(payload.iv) ||
      !Buffer.isBuffer(payload.authTag) ||
      payload.iv.length !== IV_LENGTH_BYTES ||
      payload.authTag.length !== AUTH_TAG_LENGTH_BYTES
    ) {
      throw new DecryptionError();
    }

    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, payload.iv, {
        authTagLength: AUTH_TAG_LENGTH_BYTES,
      });
      decipher.setAAD(aad);
      decipher.setAuthTag(payload.authTag);
      return Buffer.concat([decipher.update(payload.ciphertext), decipher.final()]);
    } catch {
      throw new DecryptionError();
    }
  }

  public encryptMessage(plaintext: string, aadInput: Omit<MessageAadInput, 'encryptionVersion'>): EncryptedPayload {
    const encryptionVersion = CURRENT_ENCRYPTION_VERSION;
    const aad = buildMessageAad({ ...aadInput, encryptionVersion });
    const plaintextBuf = Buffer.from(plaintext, 'utf8');
    try {
      return this.encryptBuffer(this.messageKey, plaintextBuf, aad, encryptionVersion);
    } finally {
      plaintextBuf.fill(0);
    }
  }

  public decryptMessage(
    payload: Pick<EncryptedPayload, 'ciphertext' | 'iv' | 'authTag'>,
    aadInput: MessageAadInput
  ): string {
    const aad = buildMessageAad(aadInput);
    const decrypted = this.decryptBuffer(this.messageKey, payload, aad);
    try {
      return decrypted.toString('utf8');
    } finally {
      decrypted.fill(0);
    }
  }

  public encryptAttachment(
    plaintextBuffer: Buffer,
    aadInput: Omit<AttachmentAadInput, 'encryptionVersion'>
  ): EncryptedPayload {
    const encryptionVersion = CURRENT_ENCRYPTION_VERSION;
    const aad = buildAttachmentAad({ ...aadInput, encryptionVersion }, 'content');
    return this.encryptBuffer(this.attachmentKey, plaintextBuffer, aad, encryptionVersion);
  }

  public decryptAttachment(
    payload: Pick<EncryptedPayload, 'ciphertext' | 'iv' | 'authTag'>,
    aadInput: AttachmentAadInput
  ): Buffer {
    const aad = buildAttachmentAad(aadInput, 'content');
    return this.decryptBuffer(this.attachmentKey, payload, aad);
  }

  public encryptOriginalFilename(
    filename: string,
    aadInput: Omit<AttachmentAadInput, 'encryptionVersion'>
  ): EncryptedPayload {
    const encryptionVersion = CURRENT_ENCRYPTION_VERSION;
    const aad = buildAttachmentAad({ ...aadInput, encryptionVersion }, 'original_name');
    const nameBuf = Buffer.from(filename, 'utf8');
    try {
      return this.encryptBuffer(this.attachmentKey, nameBuf, aad, encryptionVersion);
    } finally {
      nameBuf.fill(0);
    }
  }

  public decryptOriginalFilename(
    payload: Pick<EncryptedPayload, 'ciphertext' | 'iv' | 'authTag'>,
    aadInput: AttachmentAadInput
  ): string {
    const aad = buildAttachmentAad(aadInput, 'original_name');
    const decrypted = this.decryptBuffer(this.attachmentKey, payload, aad);
    try {
      return decrypted.toString('utf8');
    } finally {
      decrypted.fill(0);
    }
  }
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generateOpaqueToken(byteLength = 32): string {
  return crypto.randomBytes(byteLength).toString('base64url');
}
