export type OtpChannel = 'sms' | 'telegram';

export type ChallengeStatus = 'pending' | 'verified' | 'expired' | 'invalidated' | 'locked';

export interface OtpChallenge {
  id: string;
  tenantId: string;
  externalRef: string | null;
  channel: OtpChannel;
  destination: string;
  codeHash: string;
  codeLength: number;
  codeVersion: number;
  attempts: number;
  maxAttempts: number;
  resendCount: number;
  lastResentAt: Date | null;
  status: ChallengeStatus;
  expiresAt: Date;
  verifiedAt: Date | null;
  invalidatedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OtpPolicy {
  otpLength: number;
  ttlSeconds: number;
  maxAttempts: number;
  resendCooldownSeconds: number;
  maxResends: number;
}

export interface RequestOtpInput {
  tenantId: string;
  channel: OtpChannel;
  destination: string;
  externalRef?: string | null;
  policy: OtpPolicy;
}

export interface RequestOtpResult {
  challenge: OtpChallenge;
  code: string;
}

export interface ResendOtpInput {
  tenantId: string;
  challengeId: string;
  policy: OtpPolicy;
}

export interface VerifyOtpInput {
  tenantId: string;
  challengeId: string;
  code: string;
}

export type VerifyOtpResult =
  | { status: 'verified'; challenge: OtpChallenge }
  | { status: 'invalid'; attemptsRemaining: number }
  | { status: 'expired' }
  | { status: 'locked'; attemptsRemaining: 0 }
  | { status: 'invalidated' }
  | { status: 'already_verified' }
  | { status: 'not_found' };
