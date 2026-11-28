import { describe, expect, it } from 'vitest';
import {
  generateApiKey,
  hashApiKey,
  parseApiKey,
  verifyApiKeyHash,
} from '../../../../src/modules/auth/api-key.js';

describe('api key generation', () => {
  it('generates a prefixed key with a 12-character key id and 32-byte secret', () => {
    const key = generateApiKey('live');

    expect(key.plaintext).toMatch(/^otp_live_[A-Za-z0-9_-]{12}_[A-Za-z0-9_-]{43}$/);
    expect(key.keyId).toHaveLength(12);
    expect(key.environment).toBe('live');
    expect(key.keyHash).toBe(hashApiKey(key.plaintext));
  });

  it('generates unique keys and key ids', () => {
    const first = generateApiKey('test');
    const second = generateApiKey('test');

    expect(first.plaintext).not.toBe(second.plaintext);
    expect(first.keyId).not.toBe(second.keyId);
  });
});

describe('api key parsing', () => {
  it('parses a generated key', () => {
    const key = generateApiKey('test');

    expect(parseApiKey(key.plaintext)).toEqual({
      environment: 'test',
      keyId: key.keyId,
      secret: expect.any(String),
    });
  });

  it('rejects malformed keys', () => {
    const invalid = [
      '',
      'nope',
      'otp_live_short_secret',
      'otp_prod_abcdefghijkl_secretsecretsecretsecret',
      'otp_live_abcdefghijkl_',
    ];

    for (const value of invalid) {
      expect(parseApiKey(value)).toBeNull();
    }
  });
});

describe('api key verification', () => {
  it('accepts the matching key only', () => {
    const key = generateApiKey('live');

    expect(verifyApiKeyHash(key.plaintext, key.keyHash)).toBe(true);
    expect(verifyApiKeyHash(`${key.plaintext}x`, key.keyHash)).toBe(false);
    expect(verifyApiKeyHash(key.plaintext, '')).toBe(false);
    expect(verifyApiKeyHash(key.plaintext, 'deadbeef')).toBe(false);
  });

  it('is deterministic', () => {
    const key = generateApiKey('live');

    expect(hashApiKey(key.plaintext)).toBe(hashApiKey(key.plaintext));
  });
});
