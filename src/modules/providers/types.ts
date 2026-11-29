import type { OtpChannel } from '../otp/types.js';

export interface ProviderSendRequest {
  tenantId: string;
  challengeId: string;
  deliveryId: string;
  channel: OtpChannel;
  destination: string;
  code: string;
  idempotencyKey: string;
}

export type ProviderSendResult =
  | { outcome: 'accepted'; providerMessageId: string; response?: unknown }
  | { outcome: 'transient_error'; code: string; message: string; retryAfterSeconds?: number }
  | { outcome: 'permanent_error'; code: string; message: string }
  | { outcome: 'unknown'; code: string; message: string };

export type ProviderMessageStatus = 'accepted' | 'sent' | 'delivered' | 'failed' | 'unknown';

export interface ProviderStatusResult {
  status: ProviderMessageStatus;
  occurredAt?: Date;
  response?: unknown;
}

export interface ProviderWebhookRequest {
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  rawBody?: string;
}

export interface ValidatedProviderEvent {
  providerMessageId: string;
  status: ProviderMessageStatus;
  occurredAt: Date;
  response?: unknown;
}

export interface Provider {
  readonly name: string;
  sendMessage(request: ProviderSendRequest): Promise<ProviderSendResult>;
  getMessageStatus(providerMessageId: string): Promise<ProviderStatusResult>;
  validateWebhook(request: ProviderWebhookRequest): Promise<ValidatedProviderEvent | null>;
  normalizeResponse(raw: unknown): ProviderSendResult;
}
