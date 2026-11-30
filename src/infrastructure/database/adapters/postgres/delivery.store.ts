import { and, desc, eq, inArray } from 'drizzle-orm';
import type { DatabaseHandle } from '../../connection.js';
import { withTenant } from '../../context.js';
import { deliveryRecords } from '../../schema.js';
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

type DeliveryRow = typeof deliveryRecords.$inferSelect;

function mapDelivery(row: DeliveryRow): DeliveryRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    challengeId: row.challengeId,
    channel: row.channel,
    provider: row.provider,
    providerMessageId: row.providerMessageId,
    state: row.state,
    attempt: row.attempt,
    maxAttempts: row.maxAttempts,
    idempotencyKey: row.idempotencyKey,
    codeVersion: row.codeVersion,
    codeExpiresAt: row.codeExpiresAt,
    requestAt: row.requestAt,
    queuedAt: row.queuedAt,
    processingAt: row.processingAt,
    providerRequestAt: row.providerRequestAt,
    providerAcceptedAt: row.providerAcceptedAt,
    sentAt: row.sentAt,
    deliveredAt: row.deliveredAt,
    nextAttemptAt: row.nextAttemptAt,
    failureCode: row.failureCode,
    failureReason: row.failureReason,
    providerResponse: row.providerResponse,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PostgresDeliveryStore implements DeliveryStore {
  constructor(private readonly handle: DatabaseHandle) {}

  async create(input: CreateDeliveryInput): Promise<CreateDeliveryResult> {
    return withTenant(this.handle, input.tenantId, async (db) => {
      const [inserted] = await db
        .insert(deliveryRecords)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          challengeId: input.challengeId,
          channel: input.channel,
          provider: input.provider,
          providerMessageId: null,
          state: 'queued',
          attempt: 1,
          maxAttempts: input.maxAttempts,
          codeVersion: input.codeVersion,
          codeExpiresAt: input.codeExpiresAt,
          nextAttemptAt: null,
          idempotencyKey: input.idempotencyKey,
          requestAt: input.now,
          queuedAt: input.now,
          processingAt: null,
          providerRequestAt: null,
          providerAcceptedAt: null,
          sentAt: null,
          deliveredAt: null,
          failureCode: null,
          failureReason: null,
          providerResponse: null,
          createdAt: input.now,
          updatedAt: input.now,
        })
        .onConflictDoNothing({ target: deliveryRecords.idempotencyKey })
        .returning();

      if (inserted) {
        return { record: mapDelivery(inserted), created: true };
      }

      const [existing] = await db
        .select()
        .from(deliveryRecords)
        .where(
          and(
            eq(deliveryRecords.tenantId, input.tenantId),
            eq(deliveryRecords.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new Error('Failed to create or resolve delivery record');
      }

      return { record: mapDelivery(existing), created: false };
    });
  }

  async findById(tenantId: string, deliveryId: string): Promise<DeliveryRecord | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .select()
        .from(deliveryRecords)
        .where(and(eq(deliveryRecords.tenantId, tenantId), eq(deliveryRecords.id, deliveryId)))
        .limit(1);

      return row ? mapDelivery(row) : null;
    });
  }

  async findByChallengeId(tenantId: string, challengeId: string): Promise<DeliveryRecord | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .select()
        .from(deliveryRecords)
        .where(
          and(eq(deliveryRecords.tenantId, tenantId), eq(deliveryRecords.challengeId, challengeId)),
        )
        .orderBy(
          desc(deliveryRecords.codeVersion),
          desc(deliveryRecords.createdAt),
          desc(deliveryRecords.id),
        )
        .limit(1);

      return row ? mapDelivery(row) : null;
    });
  }

  async findByProviderMessageId(
    tenantId: string,
    provider: string,
    providerMessageId: string,
  ): Promise<DeliveryRecord | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .select()
        .from(deliveryRecords)
        .where(
          and(
            eq(deliveryRecords.tenantId, tenantId),
            eq(deliveryRecords.provider, provider),
            eq(deliveryRecords.providerMessageId, providerMessageId),
          ),
        )
        .limit(1);

      return row ? mapDelivery(row) : null;
    });
  }

  async markProcessing(
    tenantId: string,
    deliveryId: string,
    at: Date,
  ): Promise<DeliveryRecord | null> {
    return this.transition(tenantId, deliveryId, ['queued'], {
      state: 'processing',
      processingAt: at,
      providerRequestAt: at,
      nextAttemptAt: null,
      updatedAt: at,
    });
  }

  async markAccepted(
    tenantId: string,
    deliveryId: string,
    input: MarkAcceptedInput,
  ): Promise<DeliveryRecord | null> {
    return this.transition(tenantId, deliveryId, ['processing', 'unknown'], {
      state: 'accepted',
      providerMessageId: input.providerMessageId,
      providerAcceptedAt: input.at,
      providerResponse: input.providerResponse ?? null,
      updatedAt: input.at,
    });
  }

  async markSent(tenantId: string, deliveryId: string, at: Date): Promise<DeliveryRecord | null> {
    return this.transition(tenantId, deliveryId, ['accepted'], {
      state: 'sent',
      sentAt: at,
      updatedAt: at,
    });
  }

  async markDelivered(
    tenantId: string,
    deliveryId: string,
    at: Date,
  ): Promise<DeliveryRecord | null> {
    return this.transition(tenantId, deliveryId, ['accepted', 'sent', 'unknown'], {
      state: 'delivered',
      deliveredAt: at,
      updatedAt: at,
    });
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
    return withTenant(this.handle, tenantId, async (db) => {
      for (let retry = 0; retry < 3; retry += 1) {
        const [current] = await db
          .select()
          .from(deliveryRecords)
          .where(and(eq(deliveryRecords.tenantId, tenantId), eq(deliveryRecords.id, deliveryId)))
          .limit(1);

        if (!current || current.state !== 'processing') {
          return null;
        }

        const [row] = await db
          .update(deliveryRecords)
          .set({
            state: 'queued',
            attempt: current.attempt + 1,
            nextAttemptAt: input.nextAttemptAt,
            failureCode: input.failureCode,
            failureReason: input.failureReason,
            updatedAt: input.at,
          })
          .where(
            and(
              eq(deliveryRecords.tenantId, tenantId),
              eq(deliveryRecords.id, deliveryId),
              eq(deliveryRecords.state, 'processing'),
              eq(deliveryRecords.attempt, current.attempt),
            ),
          )
          .returning();

        if (row) {
          return mapDelivery(row);
        }
      }

      return null;
    });
  }

  private fail(
    tenantId: string,
    deliveryId: string,
    state: DeliveryState,
    allowedFrom: readonly DeliveryState[],
    input: MarkFailureInput,
  ): Promise<DeliveryRecord | null> {
    return this.transition(tenantId, deliveryId, allowedFrom, {
      state,
      failureCode: input.code,
      failureReason: input.reason,
      updatedAt: input.at,
    });
  }

  private async transition(
    tenantId: string,
    deliveryId: string,
    from: readonly DeliveryState[],
    values: Partial<typeof deliveryRecords.$inferInsert>,
  ): Promise<DeliveryRecord | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .update(deliveryRecords)
        .set(values)
        .where(
          and(
            eq(deliveryRecords.tenantId, tenantId),
            eq(deliveryRecords.id, deliveryId),
            inArray(deliveryRecords.state, [...from]),
          ),
        )
        .returning();

      return row ? mapDelivery(row) : null;
    });
  }
}
