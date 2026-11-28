import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { KeyEnvironment } from './types.js';

const API_KEY_PATTERN = /^otp_(live|test)_([A-Za-z0-9_-]{12})_([A-Za-z0-9_-]{20,})$/;

export interface ParsedApiKey {
  environment: KeyEnvironment;
  keyId: string;
  secret: string;
}

export interface GeneratedApiKey {
  plaintext: string;
  keyId: string;
  keyHash: string;
  environment: KeyEnvironment;
}

export function hashApiKey(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

export function generateApiKey(
  environment: KeyEnvironment,
  keyId: string = randomBytes(9).toString('base64url'),
): GeneratedApiKey {
  const secret = randomBytes(32).toString('base64url');
  const plaintext = `otp_${environment}_${keyId}_${secret}`;

  return {
    plaintext,
    keyId,
    keyHash: hashApiKey(plaintext),
    environment,
  };
}

export function parseApiKey(plaintext: string): ParsedApiKey | null {
  const match = API_KEY_PATTERN.exec(plaintext);
  if (!match) {
    return null;
  }

  const environment = match[1];
  const keyId = match[2];
  const secret = match[3];

  if (!environment || !keyId || !secret) {
    return null;
  }

  return { environment: environment as KeyEnvironment, keyId, secret };
}

export function verifyApiKeyHash(plaintext: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashApiKey(plaintext), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');

  if (actual.length !== expected.length || actual.length === 0) {
    return false;
  }

  return timingSafeEqual(actual, expected);
}
