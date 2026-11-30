import type {
  CreateDeliveryInput,
  CreateDeliveryResult,
  DeliveryRecord,
} from '../../../modules/delivery/types.js';

export interface MarkAcceptedInput {
  providerMessageId: string;
  providerResponse?: unknown;
  at: Date;
}

export interface MarkFailureInput {
  code: string;
  reason: string;
  at: Date;
}

export interface ScheduleRetryInput {
  nextAttemptAt: Date;
  failureCode: string;
  failureReason: string;
  at: Date;
}

export interface DeliveryStore {
  create(input: CreateDeliveryInput): Promise<CreateDeliveryResult>;
  findById(tenantId: string, deliveryId: string): Promise<DeliveryRecord | null>;
  findByChallengeId(tenantId: string, challengeId: string): Promise<DeliveryRecord | null>;
  findByProviderMessageId(
    tenantId: string,
    provider: string,
    providerMessageId: string,
  ): Promise<DeliveryRecord | null>;
  markProcessing(tenantId: string, deliveryId: string, at: Date): Promise<DeliveryRecord | null>;
  markAccepted(
    tenantId: string,
    deliveryId: string,
    input: MarkAcceptedInput,
  ): Promise<DeliveryRecord | null>;
  markSent(tenantId: string, deliveryId: string, at: Date): Promise<DeliveryRecord | null>;
  markDelivered(tenantId: string, deliveryId: string, at: Date): Promise<DeliveryRecord | null>;
  markFailed(
    tenantId: string,
    deliveryId: string,
    input: MarkFailureInput,
  ): Promise<DeliveryRecord | null>;
  markExpired(
    tenantId: string,
    deliveryId: string,
    input: MarkFailureInput,
  ): Promise<DeliveryRecord | null>;
  markUnknown(
    tenantId: string,
    deliveryId: string,
    input: MarkFailureInput,
  ): Promise<DeliveryRecord | null>;
  scheduleRetry(
    tenantId: string,
    deliveryId: string,
    input: ScheduleRetryInput,
  ): Promise<DeliveryRecord | null>;
}
