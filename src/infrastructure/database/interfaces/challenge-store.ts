import type { ChallengeStatus, OtpChallenge, OtpChannel } from '../../../modules/otp/types.js';

export interface CreateChallengeRecord {
  id: string;
  tenantId: string;
  externalRef: string | null;
  channel: OtpChannel;
  destination: string;
  codeHash: string;
  codeLength: number;
  maxAttempts: number;
  expiresAt: Date;
  now: Date;
}

export interface ReplaceCodeRecord {
  codeHash: string;
  expiresAt: Date;
  now: Date;
}

export interface InvalidateActiveInput {
  externalRef?: string | null;
  destination?: string;
}

export interface ChallengeStore {
  create(input: CreateChallengeRecord): Promise<OtpChallenge>;
  findById(tenantId: string, challengeId: string): Promise<OtpChallenge | null>;
  invalidateActive(tenantId: string, input: InvalidateActiveInput, at: Date): Promise<number>;
  incrementAttempts(tenantId: string, challengeId: string, at: Date): Promise<OtpChallenge | null>;
  markVerified(tenantId: string, challengeId: string, at: Date): Promise<boolean>;
  markExpired(tenantId: string, challengeId: string, at: Date): Promise<boolean>;
  markInvalidated(tenantId: string, challengeId: string, at: Date): Promise<boolean>;
  replaceCode(
    tenantId: string,
    challengeId: string,
    input: ReplaceCodeRecord,
  ): Promise<OtpChallenge | null>;
}

export type { ChallengeStatus };
