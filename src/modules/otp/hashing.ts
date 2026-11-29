import { createHmac, timingSafeEqual } from 'node:crypto';

export const MIN_PEPPER_LENGTH = 16;

export function assertPepper(pepper: string): void {
  if (typeof pepper !== 'string' || pepper.length < MIN_PEPPER_LENGTH) {
    throw new Error(`OTP hash pepper must be at least ${MIN_PEPPER_LENGTH} characters`);
  }
}

export function computeOtpHash(pepper: string, challengeId: string, code: string): string {
  return createHmac('sha256', pepper).update(`${challengeId}:${code}`, 'utf8').digest('hex');
}

export function verifyOtpHash(
  pepper: string,
  challengeId: string,
  code: string,
  expectedHash: string,
): boolean {
  const actual = Buffer.from(computeOtpHash(pepper, challengeId, code), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');

  if (actual.length !== expected.length || actual.length === 0) {
    return false;
  }

  return timingSafeEqual(actual, expected);
}
