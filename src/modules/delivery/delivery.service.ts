import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ChallengeStore } from '../../infrastructure/database/interfaces/challenge-store.js';
import type { DeliveryStore } from '../../infrastructure/database/interfaces/delivery-store.js';
import { internal } from '../../shared/errors/index.js';
import type { OtpChallenge, OtpChannel } from '../otp/types.js';
import { redactProviderResponse } from '../providers/redaction.js';
import type { Provider, ProviderSendResult } from '../providers/types.js';
import { isTerminalDeliveryState } from './delivery-state.js';
import { publishDeliveryEvent } from './events.js';
import type { DeliveryEventErrorHandler, DeliveryEventPublisher } from './events.js';
import { deliveryIdempotencyKey } from './idempotency.js';
import type { PayloadCipher } from './payload-cipher.js';
import type { DeliveryQueue, DeliveryQueueJob } from './queue.js';
import type { DeliveryJobPayload, DeliveryRecord, ProcessDeliveryResult } from './types.js';

const deliveryJobSchema = z.object({
  version: z.literal(1),
  deliveryId: z.string().min(1).max(128),
  tenantId: z.string().min(1).max(128),
  challengeId: z.string().min(1).max(128),
  codeVersion: z.number().int().min(1),
  channel: z.enum(['sms', 'telegram']),
  provider: z.string().min(1).max(64),
  destination: z.string().min(1).max(128),
  code: z.string().regex(/^\d{4,10}$/),
  codeExpiresAt: z.string().datetime(),
  attempt: z.number().int().min(1),
  maxAttempts: z.number().int().min(1),
});

export interface EnqueueOtpDeliveryInput {
  tenantId: string;
  challenge: OtpChallenge;
  code: string;
  provider: string;
  channel?: OtpChannel;
}

export interface DeliveryServiceOptions {
  deliveries: DeliveryStore;
  challenges: ChallengeStore;
  queue: DeliveryQueue;
  cipher: PayloadCipher;
  providers: readonly Provider[] | Record<string, Provider>;
  now?: () => Date;
  newDeliveryId?: () => string;
  maxAttempts?: number;
  retryBaseSeconds?: number;
  retryMaxSeconds?: number;
  events?: DeliveryEventPublisher | null;
  onEventError?: DeliveryEventErrorHandler;
}

export class DeliveryService {
  private readonly deliveries: DeliveryStore;
  private readonly challenges: ChallengeStore;
  private readonly queue: DeliveryQueue;
  private readonly cipher: PayloadCipher;
  private readonly providers = new Map<string, Provider>();
  private readonly now: () => Date;
  private readonly newDeliveryId: () => string;
  private readonly maxAttempts: number;
  private readonly retryBaseSeconds: number;
  private readonly retryMaxSeconds: number;
  private readonly events: DeliveryEventPublisher | null;
  private readonly onEventError: DeliveryEventErrorHandler | undefined;

  constructor(options: DeliveryServiceOptions) {
    this.deliveries = options.deliveries;
    this.challenges = options.challenges;
    this.queue = options.queue;
    this.cipher = options.cipher;
    this.now = options.now ?? (() => new Date());
    this.newDeliveryId = options.newDeliveryId ?? (() => randomUUID());
    this.maxAttempts = options.maxAttempts ?? 3;
    this.retryBaseSeconds = options.retryBaseSeconds ?? 30;
    this.retryMaxSeconds = options.retryMaxSeconds ?? 900;
    this.events = options.events ?? null;
    this.onEventError = options.onEventError;

    const providers = Array.isArray(options.providers)
      ? options.providers
      : Object.values(options.providers);

    for (const provider of providers) {
      this.providers.set(provider.name, provider);
    }
  }

  async enqueueOtpDelivery(input: EnqueueOtpDeliveryInput): Promise<DeliveryRecord> {
    const provider = this.providers.get(input.provider);
    if (!provider) {
      throw internal(`Delivery provider "${input.provider}" is not configured`);
    }

    if (input.challenge.tenantId !== input.tenantId) {
      throw internal('Challenge does not belong to the delivery tenant');
    }

    const now = this.now();
    const channel = input.channel ?? input.challenge.channel;
    const idempotencyKey = deliveryIdempotencyKey(input.challenge.id, input.challenge.codeVersion);

    const { record, created } = await this.deliveries.create({
      id: this.newDeliveryId(),
      tenantId: input.tenantId,
      challengeId: input.challenge.id,
      channel,
      provider: provider.name,
      idempotencyKey,
      codeVersion: input.challenge.codeVersion,
      codeExpiresAt: input.challenge.expiresAt,
      maxAttempts: this.maxAttempts,
      now,
    });

    if (created || record.state === 'queued') {
      const payload: DeliveryJobPayload = {
        version: 1,
        deliveryId: record.id,
        tenantId: record.tenantId,
        challengeId: record.challengeId,
        codeVersion: record.codeVersion,
        channel: record.channel,
        provider: record.provider,
        destination: input.challenge.destination,
        code: input.code,
        codeExpiresAt: input.challenge.expiresAt.toISOString(),
        attempt: record.attempt,
        maxAttempts: record.maxAttempts,
      };

      await this.enqueuePayload(payload);
      await this.publish(record);
    }

    return record;
  }

  async findLatestForChallenge(
    tenantId: string,
    challengeId: string,
  ): Promise<DeliveryRecord | null> {
    return this.deliveries.findByChallengeId(tenantId, challengeId);
  }

  async processJob(job: DeliveryQueueJob): Promise<ProcessDeliveryResult> {
    const payload = this.decodeJob(job);
    if (!payload.ok) {
      await this.queue.deadLetter(job, payload.reason);
      return { outcome: 'invalid', reason: payload.reason };
    }

    const data = payload.value;
    if (data.deliveryId !== job.deliveryId || data.attempt !== job.attempt) {
      await this.queue.deadLetter(job, 'payload_mismatch');
      return { outcome: 'invalid', reason: 'payload_mismatch' };
    }

    const now = this.now();
    const record = await this.deliveries.findById(data.tenantId, data.deliveryId);

    if (!record) {
      await this.queue.deadLetter(job, 'delivery_not_found');
      return { outcome: 'ignored', deliveryId: data.deliveryId, reason: 'delivery_not_found' };
    }

    if (isTerminalDeliveryState(record.state)) {
      return { outcome: 'ignored', deliveryId: record.id, reason: `terminal_${record.state}` };
    }

    if (record.attempt !== data.attempt) {
      return { outcome: 'ignored', deliveryId: record.id, reason: 'stale_attempt' };
    }

    const challenge = await this.challenges.findById(data.tenantId, data.challengeId);

    if (!challenge) {
      return this.fail(record, 'challenge_not_found', 'Challenge no longer exists', job);
    }

    if (challenge.codeVersion !== data.codeVersion) {
      return this.expire(record, 'code_superseded', 'A newer code version superseded this job');
    }

    if (challenge.status !== 'pending') {
      return this.expire(record, 'challenge_not_pending', `Challenge is ${challenge.status}`);
    }

    const codeExpiresAt = new Date(data.codeExpiresAt);
    if (
      challenge.expiresAt.getTime() <= now.getTime() ||
      codeExpiresAt.getTime() <= now.getTime()
    ) {
      return this.expire(record, 'code_expired', 'The OTP code expired before delivery');
    }

    const processing = await this.deliveries.markProcessing(data.tenantId, data.deliveryId, now);
    if (!processing) {
      const latest = await this.deliveries.findById(data.tenantId, data.deliveryId);
      if (!latest) {
        await this.queue.deadLetter(job, 'delivery_not_found');
        return { outcome: 'ignored', deliveryId: data.deliveryId, reason: 'delivery_not_found' };
      }
      return {
        outcome: 'ignored',
        deliveryId: data.deliveryId,
        reason: `state_${latest.state}`,
      };
    }

    const provider = this.providers.get(data.provider);
    if (!provider) {
      return this.fail(record, 'provider_not_configured', 'Provider is not configured', job);
    }

    let result: ProviderSendResult;
    try {
      result = await provider.sendMessage({
        tenantId: data.tenantId,
        challengeId: data.challengeId,
        deliveryId: data.deliveryId,
        channel: data.channel,
        destination: data.destination,
        code: data.code,
        idempotencyKey: record.idempotencyKey,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Provider call threw';
      const unknown = await this.deliveries.markUnknown(data.tenantId, data.deliveryId, {
        code: 'provider_exception',
        reason,
        at: now,
      });
      await this.publish(unknown);
      await this.queue.deadLetter(job, 'provider_exception');
      return { outcome: 'unknown', deliveryId: data.deliveryId, failureCode: 'provider_exception' };
    }

    switch (result.outcome) {
      case 'accepted': {
        const accepted = await this.deliveries.markAccepted(data.tenantId, data.deliveryId, {
          providerMessageId: result.providerMessageId,
          providerResponse: redactProviderResponse(result.response),
          at: now,
        });
        await this.publish(accepted);
        return { outcome: 'accepted', deliveryId: data.deliveryId };
      }
      case 'permanent_error': {
        return this.fail(record, result.code, result.message, job);
      }
      case 'unknown': {
        const unknown = await this.deliveries.markUnknown(data.tenantId, data.deliveryId, {
          code: result.code,
          reason: result.message,
          at: now,
        });
        await this.publish(unknown);
        await this.queue.deadLetter(job, result.code);
        return { outcome: 'unknown', deliveryId: data.deliveryId, failureCode: result.code };
      }
      case 'transient_error': {
        if (data.attempt < data.maxAttempts) {
          const delaySeconds = Math.min(
            this.retryMaxSeconds,
            Math.max(0, result.retryAfterSeconds ?? this.retryDelaySeconds(data.attempt)),
          );
          const nextAttemptAt = new Date(now.getTime() + delaySeconds * 1000);
          const updated = await this.deliveries.scheduleRetry(data.tenantId, data.deliveryId, {
            nextAttemptAt,
            failureCode: result.code,
            failureReason: result.message,
            at: now,
          });

          if (!updated) {
            return {
              outcome: 'ignored',
              deliveryId: data.deliveryId,
              reason: 'retry_state_changed',
            };
          }

          try {
            await this.enqueuePayload(
              { ...data, attempt: updated.attempt, maxAttempts: updated.maxAttempts },
              delaySeconds,
            );
            await this.publish(updated);
          } catch {
            const failed = await this.deliveries.markFailed(data.tenantId, data.deliveryId, {
              code: 'enqueue_failed',
              reason: 'Failed to enqueue retry job',
              at: now,
            });
            await this.publish(failed);
            await this.queue.deadLetter(job, 'enqueue_failed');
            return {
              outcome: 'failed',
              deliveryId: data.deliveryId,
              failureCode: 'enqueue_failed',
            };
          }

          return {
            outcome: 'retry_scheduled',
            deliveryId: data.deliveryId,
            attempt: updated.attempt,
            nextAttemptAt,
          };
        }

        return this.fail(record, 'retry_exhausted', result.message, job);
      }
    }
  }

  private decodeJob(
    job: DeliveryQueueJob,
  ): { ok: true; value: DeliveryJobPayload } | { ok: false; reason: string } {
    try {
      const parsed = deliveryJobSchema.safeParse(JSON.parse(this.cipher.decrypt(job.payload)));
      if (!parsed.success) {
        return { ok: false, reason: 'invalid_payload' };
      }
      return { ok: true, value: parsed.data };
    } catch {
      return { ok: false, reason: 'payload_decryption_failed' };
    }
  }

  private async enqueuePayload(payload: DeliveryJobPayload, delaySeconds = 0): Promise<void> {
    await this.queue.enqueue(
      {
        deliveryId: payload.deliveryId,
        attempt: payload.attempt,
        payload: this.cipher.encrypt(JSON.stringify(payload)),
      },
      { delaySeconds },
    );
  }

  private async fail(
    record: DeliveryRecord,
    code: string,
    reason: string,
    job: DeliveryQueueJob,
  ): Promise<ProcessDeliveryResult> {
    const now = this.now();
    const updated = await this.deliveries.markFailed(record.tenantId, record.id, {
      code,
      reason,
      at: now,
    });

    if (!updated) {
      return { outcome: 'ignored', deliveryId: record.id, reason: 'failure_state_changed' };
    }

    await this.publish(updated);
    await this.queue.deadLetter(job, code);
    return { outcome: 'failed', deliveryId: record.id, failureCode: code };
  }

  private async expire(
    record: DeliveryRecord,
    code: string,
    reason: string,
  ): Promise<ProcessDeliveryResult> {
    const updated = await this.deliveries.markExpired(record.tenantId, record.id, {
      code,
      reason,
      at: this.now(),
    });

    if (!updated) {
      return { outcome: 'ignored', deliveryId: record.id, reason: 'expiry_state_changed' };
    }

    await this.publish(updated);
    return { outcome: 'expired', deliveryId: record.id, failureCode: code };
  }

  private async publish(record: DeliveryRecord | null): Promise<void> {
    await publishDeliveryEvent(this.events, this.onEventError, record);
  }

  private retryDelaySeconds(attempt: number): number {
    return Math.min(this.retryMaxSeconds, this.retryBaseSeconds * 2 ** (attempt - 1));
  }
}
