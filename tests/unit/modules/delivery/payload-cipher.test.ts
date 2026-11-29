import { describe, expect, it } from 'vitest';
import {
  AesGcmPayloadCipher,
  createQueueEncryptionKey,
  parseQueueEncryptionKey,
} from '../../../../src/infrastructure/crypto/aes-gcm-payload-cipher.js';

describe('AesGcmPayloadCipher', () => {
  it('round-trips plaintext and uses a fresh IV per encryption', () => {
    const cipher = new AesGcmPayloadCipher(parseQueueEncryptionKey(createQueueEncryptionKey()));
    const plaintext = JSON.stringify({ code: '123456', destination: '+15551234567' });

    const first = cipher.encrypt(plaintext);
    const second = cipher.encrypt(plaintext);

    expect(first).not.toBe(second);
    expect(cipher.decrypt(first)).toBe(plaintext);
    expect(cipher.decrypt(second)).toBe(plaintext);
  });

  it('does not expose the plaintext in the ciphertext', () => {
    const cipher = new AesGcmPayloadCipher(parseQueueEncryptionKey(createQueueEncryptionKey()));

    const encrypted = cipher.encrypt('code=123456&destination=%2B15551234567');

    expect(encrypted).not.toContain('123456');
    expect(encrypted).not.toContain('15551234567');
  });

  it('rejects tampered ciphertext', () => {
    const cipher = new AesGcmPayloadCipher(parseQueueEncryptionKey(createQueueEncryptionKey()));
    const encrypted = cipher.encrypt('secret');

    expect(() => cipher.decrypt(`${encrypted.slice(0, -2)}aa`)).toThrow();
    expect(() => cipher.decrypt('not-a-payload')).toThrow();
  });

  it('rejects decryption with the wrong key', () => {
    const first = new AesGcmPayloadCipher(parseQueueEncryptionKey(createQueueEncryptionKey()));
    const second = new AesGcmPayloadCipher(parseQueueEncryptionKey(createQueueEncryptionKey()));

    expect(() => second.decrypt(first.encrypt('secret'))).toThrow();
  });
});

describe('parseQueueEncryptionKey', () => {
  it('accepts 64 hex characters and 32-byte base64/base64url', () => {
    const hex = '11'.repeat(32);
    const base64 = Buffer.alloc(32, 7).toString('base64');
    const base64url = Buffer.alloc(32, 9).toString('base64url');

    expect(parseQueueEncryptionKey(hex).length).toBe(32);
    expect(parseQueueEncryptionKey(base64).length).toBe(32);
    expect(parseQueueEncryptionKey(base64url).length).toBe(32);
  });

  it('rejects empty or incorrectly sized keys', () => {
    expect(() => parseQueueEncryptionKey('')).toThrow(/empty/i);
    expect(() => parseQueueEncryptionKey('short')).toThrow(/32 bytes/i);
    expect(() => new AesGcmPayloadCipher(Buffer.alloc(16))).toThrow(/32 bytes/i);
  });
});
