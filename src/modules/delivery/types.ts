import type { OtpChannel } from '../otp/types.js';

export type DeliveryState =
  'queued' | 'processing' | 'accepted' | 'sent' | 'delivered' | 'failed' | 'expired' | 'unknown';

export interface DeliveryRecord {
  id: string;
  tenantId: string;
  challengeId: string;
  channel: OtpChannel;
  provider: string;
  providerMessageId: string | null;
  state: DeliveryState;
  attempt: number;
  maxAttempts: number;
  idempotencyKey: string;
  codeVersion: number;
  codeExpiresAt: Date | null;
  requestAt: Date | null;
  queuedAt: Date | null;
  processingAt: Date | null;
  providerRequestAt: Date | null;
  providerAcceptedAt: Date | null;
  sentAt: Date | null;
  deliveredAt: Date | null;
  nextAttemptAt: Date | null;
  failureCode: string | null;
  failureReason: string | null;
  providerResponse: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateDeliveryInput {
  id: string;
  tenantId: string;
  challengeId: string;
  channel: OtpChannel;
  provider: string;
  idempotencyKey: string;
  codeVersion: number;
  codeExpiresAt: Date;
  maxAttempts: number;
  now: Date;
}

export interface CreateDeliveryResult {
  record: DeliveryRecord;
  created: boolean;
}

export interface DeliveryJobPayload {
  version: 1;
  deliveryId: string;
  tenantId: string;
  challengeId: string;
  codeVersion: number;
  channel: OtpChannel;
  provider: string;
  destination: string;
  code: string;
  codeExpiresAt: string;
  attempt: number;
  maxAttempts: number;
}

export type ProcessDeliveryResult =
  | { outcome: 'accepted'; deliveryId: string }
  | { outcome: 'retry_scheduled'; deliveryId: string; attempt: number; nextAttemptAt: Date }
  | { outcome: 'failed'; deliveryId: string; failureCode: string }
  | { outcome: 'expired'; deliveryId: string; failureCode: string }
  | { outcome: 'unknown'; deliveryId: string; failureCode: string }
  | { outcome: 'ignored'; deliveryId: string; reason: string }
  | { outcome: 'invalid'; reason: string };
