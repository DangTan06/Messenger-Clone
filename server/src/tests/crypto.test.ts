import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  CryptoService,
  CURRENT_ENCRYPTION_VERSION,
  DecryptionError,
} from '../crypto/cryptoService.js';

describe('CryptoService (AES-256-GCM + HKDF-SHA256)', () => {
  const masterKeyA = crypto.randomBytes(32);
  const masterKeyB = crypto.randomBytes(32);
  const serviceA = new CryptoService(masterKeyA, 'v1');
  const serviceB = new CryptoService(masterKeyB, 'v1');

  const msgAad = {
    messageId: 'msg-001',
    conversationId: 'conv-001',
    senderId: 'user-001',
  };

  const attAad = {
    attachmentId: 'att-001',
    uploaderId: 'user-001',
    conversationId: 'conv-001',
  };

  it('round-trips Vietnamese UTF-8 message plaintext cleanly', () => {
    const plaintext = 'Xin chào! Đây là tin nhắn tiếng Việt có emoji 🎉🔐 và ký tự đặc biệt.';
    const encrypted = serviceA.encryptMessage(plaintext, msgAad);

    assert.equal(encrypted.iv.length, 12);
    assert.equal(encrypted.authTag.length, 16);
    assert.equal(encrypted.keyId, 'v1');
    assert.equal(encrypted.encryptionVersion, CURRENT_ENCRYPTION_VERSION);
    assert.equal(encrypted.ciphertext.toString('utf8').includes('Xin chào'), false);

    const decrypted = serviceA.decryptMessage(encrypted, {
      ...msgAad,
      encryptionVersion: encrypted.encryptionVersion,
    });
    assert.equal(decrypted, plaintext);
  });

  it('produces unique random IV and ciphertext on repeated encryption of identical plaintext', () => {
    const plaintext = 'Nội dung lặp lại giống hệt nhau';
    const first = serviceA.encryptMessage(plaintext, msgAad);
    const second = serviceA.encryptMessage(plaintext, msgAad);

    assert.equal(first.iv.equals(second.iv), false);
    assert.equal(first.ciphertext.equals(second.ciphertext), false);
    assert.equal(first.authTag.equals(second.authTag), false);
  });

  it('rejects decryption with a wrong master key', () => {
    const encrypted = serviceA.encryptMessage('Bí mật tuyệt đối', msgAad);

    assert.throws(
      () =>
        serviceB.decryptMessage(encrypted, {
          ...msgAad,
          encryptionVersion: encrypted.encryptionVersion,
        }),
      DecryptionError
    );
  });

  it('rejects tampered ciphertext, tampered authTag, and tampered IV', () => {
    const encrypted = serviceA.encryptMessage('Tin nhắn cần bảo vệ toàn vẹn', msgAad);

    const badCiphertext = Buffer.from(encrypted.ciphertext);
    badCiphertext[0] = (badCiphertext[0] ?? 0) ^ 0xff;
    assert.throws(
      () =>
        serviceA.decryptMessage(
          { ...encrypted, ciphertext: badCiphertext },
          { ...msgAad, encryptionVersion: encrypted.encryptionVersion }
        ),
      DecryptionError
    );

    const badTag = Buffer.from(encrypted.authTag);
    badTag[badTag.length - 1] = (badTag[badTag.length - 1] ?? 0) ^ 0x01;
    assert.throws(
      () =>
        serviceA.decryptMessage(
          { ...encrypted, authTag: badTag },
          { ...msgAad, encryptionVersion: encrypted.encryptionVersion }
        ),
      DecryptionError
    );

    const badIv = Buffer.from(encrypted.iv);
    badIv[0] = (badIv[0] ?? 0) ^ 0x80;
    assert.throws(
      () =>
        serviceA.decryptMessage(
          { ...encrypted, iv: badIv },
          { ...msgAad, encryptionVersion: encrypted.encryptionVersion }
        ),
      DecryptionError
    );
  });

  it('rejects decryption when any AAD metadata field is altered', () => {
    const encrypted = serviceA.encryptMessage('Ràng buộc metadata bằng AAD', msgAad);

    assert.throws(
      () =>
        serviceA.decryptMessage(encrypted, {
          ...msgAad,
          messageId: 'msg-002',
          encryptionVersion: encrypted.encryptionVersion,
        }),
      DecryptionError
    );

    assert.throws(
      () =>
        serviceA.decryptMessage(encrypted, {
          ...msgAad,
          conversationId: 'conv-002',
          encryptionVersion: encrypted.encryptionVersion,
        }),
      DecryptionError
    );

    assert.throws(
      () =>
        serviceA.decryptMessage(encrypted, {
          ...msgAad,
          senderId: 'user-999',
          encryptionVersion: encrypted.encryptionVersion,
        }),
      DecryptionError
    );

    assert.throws(
      () =>
        serviceA.decryptMessage(encrypted, {
          ...msgAad,
          encryptionVersion: 2,
        }),
      DecryptionError
    );
  });

  it('uses distinct HKDF-derived keys for messages and attachments (domain separation)', () => {
    const content = Buffer.from('Dữ liệu nhị phân tệp đính kèm', 'utf8');
    const encFile = serviceA.encryptAttachment(content, attAad);
    const decFile = serviceA.decryptAttachment(encFile, {
      ...attAad,
      encryptionVersion: encFile.encryptionVersion,
    });
    assert.equal(decFile.equals(content), true);

    // Cross-domain decryption must fail
    assert.throws(
      () =>
        serviceA.decryptMessage(encFile, {
          messageId: attAad.attachmentId,
          conversationId: attAad.conversationId,
          senderId: attAad.uploaderId,
          encryptionVersion: encFile.encryptionVersion,
        }),
      DecryptionError
    );
  });

  it('round-trips original filename encryption and prevents swapping filename with file content', () => {
    const encName = serviceA.encryptOriginalFilename('bao-cao-tai-chinh.pdf', {
      attachmentId: 'att-avatar-1',
      uploaderId: 'user-1',
      conversationId: null,
    });

    const decName = serviceA.decryptOriginalFilename(encName, {
      attachmentId: 'att-avatar-1',
      uploaderId: 'user-1',
      conversationId: null,
      encryptionVersion: encName.encryptionVersion,
    });
    assert.equal(decName, 'bao-cao-tai-chinh.pdf');

    // Filename ciphertext cannot be decrypted as attachment file content
    assert.throws(
      () =>
        serviceA.decryptAttachment(encName, {
          attachmentId: 'att-avatar-1',
          uploaderId: 'user-1',
          conversationId: null,
          encryptionVersion: encName.encryptionVersion,
        }),
      DecryptionError
    );
  });
});
