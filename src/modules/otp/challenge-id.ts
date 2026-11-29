import { randomBytes } from 'node:crypto';

export function generateChallengeId(): string {
  return `ch_${randomBytes(16).toString('base64url')}`;
}
