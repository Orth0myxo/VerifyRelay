import type {
  CreateDeliveryInput,
  CreateDeliveryResult,
  DeliveryRecord,
  DeliveryState,
} from '../../../../modules/delivery/types.js';
import type {
  DeliveryStore,
  MarkAcceptedInput,
  MarkFailureInput,
  ScheduleRetryInput,
} from '../../interfaces/delivery-store.js';

function clone(record: DeliveryRecord): DeliveryRecord {
  return { ...record };
}

function isNewerDelivery(candidate: DeliveryRecord, current: DeliveryRecord): boolean {
  if (candidate.codeVersion !== current.codeVersion) {
    return candidate.codeVersion > current.codeVersion;
  }
  if (candidate.createdAt.getTime() !== current.createdAt.getTime()) {
    return candidate.createdAt.getTime() > current.createdAt.getTime();
  }
  return candidate.id > current.id;
}

export class InMemoryDeliveryStore implements DeliveryStore {
  private readonly records = new Map<string, DeliveryRecord>();
  private readonly byIdempotencyKey = new Map<string, string>();

  async create(input: CreateDeliveryInput): Promise<CreateDeliveryResult> {
    const existingId = this.byIdempotencyKey.get(input.idempotencyKey);
    if (existingId) {
      const existing = this.records.get(existingId);
      if (!existing) {
        throw new Error('Delivery idempotency index is inconsistent');
      }
      return { record: clone(existing), created: false };
    }

    const record: DeliveryRecord = {
      id: input.id,
      tenantId: input.tenantId,
      challengeId: input.challengeId,
      channel: input.channel,
      provider: input.provider,
      providerMessageId: null,
      state: 'queued',
      attempt: 1,
      maxAttempts: input.maxAttempts,
      idempotencyKey: input.idempotencyKey,
      codeVersion: input.codeVersion,
      codeExpiresAt: input.codeExpiresAt,
      requestAt: input.now,
      queuedAt: input.now,
      processingAt: null,
      providerRequestAt: null,
      providerAcceptedAt: null,
      sentAt: null,
      deliveredAt: null,
      nextAttemptAt: null,
      failureCode: null,
      failureReason: null,
      providerResponse: null,
      createdAt: input.now,
      updatedAt: input.now,
    };

    this.records.set(record.id, record);
    this.byIdempotencyKey.set(record.idempotencyKey, record.id);
    return { record: clone(record), created: true };
  }

  async findById(tenantId: string, deliveryId: string): Promise<DeliveryRecord | null> {
    const record = this.records.get(deliveryId);
    if (!record || record.tenantId !== tenantId) {
      return null;
    }
    return clone(record);
  }

  async findByChallengeId(tenantId: string, challengeId: string): Promise<DeliveryRecord | null> {
    let latest: DeliveryRecord | null = null;

    for (const record of this.records.values()) {
      if (record.tenantId !== tenantId || record.challengeId !== challengeId) {
        continue;
      }

      if (!latest || isNewerDelivery(record, latest)) {
        latest = record;
      }
    }

    return latest ? clone(latest) : null;
  }

  async findByProviderMessageId(
    tenantId: string,
    provider: string,
    providerMessageId: string,
  ): Promise<DeliveryRecord | null> {
    for (const record of this.records.values()) {
      if (
        record.tenantId === tenantId &&
        record.provider === provider &&
        record.providerMessageId === providerMessageId
      ) {
        return clone(record);
      }
    }
    return null;
  }

  async markProcessing(
    tenantId: string,
    deliveryId: string,
    at: Date,
  ): Promise<DeliveryRecord | null> {
    return this.update(tenantId, deliveryId, ['queued'], (record) => ({
      ...record,
      state: 'processing',
      processingAt: at,
      providerRequestAt: at,
      nextAttemptAt: null,
      updatedAt: at,
    }));
  }

  async markAccepted(
    tenantId: string,
    deliveryId: string,
    input: MarkAcceptedInput,
  ): Promise<DeliveryRecord | null> {
    return this.update(tenantId, deliveryId, ['processing', 'unknown'], (record) => ({
      ...record,
      state: 'accepted',
      providerMessageId: input.providerMessageId,
      providerAcceptedAt: input.at,
      providerResponse: input.providerResponse ?? null,
      updatedAt: input.at,
    }));
  }

  async markSent(tenantId: string, deliveryId: string, at: Date): Promise<DeliveryRecord | null> {
    return this.update(tenantId, deliveryId, ['accepted'], (record) => ({
      ...record,
      state: 'sent',
      sentAt: at,
      updatedAt: at,
    }));
  }

  async markDelivered(
    tenantId: string,
    deliveryId: string,
    at: Date,
  ): Promise<DeliveryRecord | null> {
    return this.update(tenantId, deliveryId, ['accepted', 'sent', 'unknown'], (record) => ({
      ...record,
      state: 'delivered',
      deliveredAt: at,
      updatedAt: at,
    }));
  }

  async markFailed(
    tenantId: string,
    deliveryId: string,
    input: MarkFailureInput,
  ): Promise<DeliveryRecord | null> {
    return this.fail(
      tenantId,
      deliveryId,
      'failed',
      ['queued', 'processing', 'accepted', 'sent', 'unknown'],
      input,
    );
  }

  async markExpired(
    tenantId: string,
    deliveryId: string,
    input: MarkFailureInput,
  ): Promise<DeliveryRecord | null> {
    return this.fail(tenantId, deliveryId, 'expired', ['queued', 'processing'], input);
  }

  async markUnknown(
    tenantId: string,
    deliveryId: string,
    input: MarkFailureInput,
  ): Promise<DeliveryRecord | null> {
    return this.fail(tenantId, deliveryId, 'unknown', ['processing', 'accepted', 'sent'], input);
  }

  async scheduleRetry(
    tenantId: string,
    deliveryId: string,
    input: ScheduleRetryInput,
  ): Promise<DeliveryRecord | null> {
    return this.update(tenantId, deliveryId, ['processing'], (record) => ({
      ...record,
      state: 'queued',
      attempt: record.attempt + 1,
      nextAttemptAt: input.nextAttemptAt,
      failureCode: input.failureCode,
      failureReason: input.failureReason,
      updatedAt: input.at,
    }));
  }

  private fail(
    tenantId: string,
    deliveryId: string,
    state: DeliveryState,
    allowedFrom: readonly DeliveryState[],
    input: MarkFailureInput,
  ): DeliveryRecord | null {
    return this.update(tenantId, deliveryId, allowedFrom, (record) => ({
      ...record,
      state,
      failureCode: input.code,
      failureReason: input.reason,
      updatedAt: input.at,
    }));
  }

  private update(
    tenantId: string,
    deliveryId: string,
    allowedFrom: readonly DeliveryState[],
    patch: (record: DeliveryRecord) => DeliveryRecord,
  ): DeliveryRecord | null {
    const record = this.records.get(deliveryId);
    if (!record || record.tenantId !== tenantId || !allowedFrom.includes(record.state)) {
      return null;
    }

    const updated = patch(record);
    this.records.set(deliveryId, updated);
    return clone(updated);
  }
}
