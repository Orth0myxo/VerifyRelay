import { and, asc, eq, lte } from 'drizzle-orm';
import type { DatabaseHandle } from '../../connection.js';
import { withTenant } from '../../context.js';
import { webhookDeliveries, webhookEndpoints } from '../../schema.js';
import type {
  CreateWebhookDeliveryInput,
  CreateWebhookDeliveryResult,
  CreateWebhookEndpointInput,
  ScheduleWebhookRetryInput,
  WebhookDelivery,
  WebhookEndpoint,
} from '../../../../modules/webhooks/types.js';
import type { WebhookStore } from '../../interfaces/webhook-store.js';

type EndpointRow = typeof webhookEndpoints.$inferSelect;
type DeliveryRow = typeof webhookDeliveries.$inferSelect;

function mapEndpoint(row: EndpointRow): WebhookEndpoint {
  return {
    id: row.id,
    tenantId: row.tenantId,
    url: row.url,
    description: row.description,
    secretCiphertext: row.secretCiphertext,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapDelivery(row: DeliveryRow): WebhookDelivery {
  return {
    id: row.id,
    tenantId: row.tenantId,
    endpointId: row.endpointId,
    eventType: row.eventType,
    eventKey: row.eventKey,
    payload: row.payload,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    nextAttemptAt: row.nextAttemptAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deliveredAt: row.deliveredAt,
  };
}

export class PostgresWebhookStore implements WebhookStore {
  constructor(private readonly handle: DatabaseHandle) {}

  async createEndpoint(input: CreateWebhookEndpointInput): Promise<WebhookEndpoint> {
    return withTenant(this.handle, input.tenantId, async (db) => {
      const [row] = await db
        .insert(webhookEndpoints)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          url: input.url,
          description: input.description ?? null,
          secretCiphertext: input.secretCiphertext,
          status: 'active',
          createdAt: input.now,
          updatedAt: input.now,
        })
        .returning();

      if (!row) {
        throw new Error('Failed to create webhook endpoint');
      }
      return mapEndpoint(row);
    });
  }

  async findEndpoint(tenantId: string, endpointId: string): Promise<WebhookEndpoint | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .select()
        .from(webhookEndpoints)
        .where(and(eq(webhookEndpoints.tenantId, tenantId), eq(webhookEndpoints.id, endpointId)))
        .limit(1);

      return row ? mapEndpoint(row) : null;
    });
  }

  async listActiveEndpoints(tenantId: string): Promise<WebhookEndpoint[]> {
    return withTenant(this.handle, tenantId, async (db) => {
      const rows = await db
        .select()
        .from(webhookEndpoints)
        .where(and(eq(webhookEndpoints.tenantId, tenantId), eq(webhookEndpoints.status, 'active')));
      return rows.map(mapEndpoint);
    });
  }

  async disableEndpoint(
    tenantId: string,
    endpointId: string,
    at: Date,
  ): Promise<WebhookEndpoint | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .update(webhookEndpoints)
        .set({ status: 'disabled', updatedAt: at })
        .where(
          and(
            eq(webhookEndpoints.tenantId, tenantId),
            eq(webhookEndpoints.id, endpointId),
            eq(webhookEndpoints.status, 'active'),
          ),
        )
        .returning();

      return row ? mapEndpoint(row) : null;
    });
  }

  async createDelivery(input: CreateWebhookDeliveryInput): Promise<CreateWebhookDeliveryResult> {
    return withTenant(this.handle, input.tenantId, async (db) => {
      const [inserted] = await db
        .insert(webhookDeliveries)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          endpointId: input.endpointId,
          eventType: input.eventType,
          eventKey: input.eventKey,
          payload: input.payload,
          status: 'pending',
          attempts: 0,
          maxAttempts: input.maxAttempts,
          nextAttemptAt: input.now,
          lastError: null,
          createdAt: input.now,
          updatedAt: input.now,
          deliveredAt: null,
        })
        .onConflictDoNothing({
          target: [
            webhookDeliveries.tenantId,
            webhookDeliveries.endpointId,
            webhookDeliveries.eventKey,
          ],
        })
        .returning();

      if (inserted) {
        return { delivery: mapDelivery(inserted), created: true };
      }

      const [existing] = await db
        .select()
        .from(webhookDeliveries)
        .where(
          and(
            eq(webhookDeliveries.tenantId, input.tenantId),
            eq(webhookDeliveries.endpointId, input.endpointId),
            eq(webhookDeliveries.eventKey, input.eventKey),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new Error('Failed to create or resolve webhook delivery');
      }
      return { delivery: mapDelivery(existing), created: false };
    });
  }

  async listDueTenantIds(now: Date, limit: number): Promise<string[]> {
    const rows = await this.handle.sql<{ tenant_id: string }[]>`
      SELECT tenant_id FROM app_due_webhook_tenants(${now.toISOString()}, ${limit})
    `;
    return rows.map((row) => row.tenant_id);
  }

  async findDelivery(tenantId: string, deliveryId: string): Promise<WebhookDelivery | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .select()
        .from(webhookDeliveries)
        .where(and(eq(webhookDeliveries.tenantId, tenantId), eq(webhookDeliveries.id, deliveryId)))
        .limit(1);

      return row ? mapDelivery(row) : null;
    });
  }

  async claimDue(tenantId: string, now: Date, limit: number): Promise<WebhookDelivery[]> {
    return withTenant(this.handle, tenantId, async (db) => {
      const rows = await db
        .select()
        .from(webhookDeliveries)
        .where(
          and(
            eq(webhookDeliveries.tenantId, tenantId),
            eq(webhookDeliveries.status, 'pending'),
            lte(webhookDeliveries.nextAttemptAt, now),
          ),
        )
        .orderBy(asc(webhookDeliveries.nextAttemptAt))
        .limit(limit)
        .for('update', { skipLocked: true });

      const claimed: WebhookDelivery[] = [];
      for (const row of rows) {
        const [updated] = await db
          .update(webhookDeliveries)
          .set({
            status: 'delivering',
            attempts: row.attempts + 1,
            updatedAt: now,
          })
          .where(
            and(
              eq(webhookDeliveries.tenantId, tenantId),
              eq(webhookDeliveries.id, row.id),
              eq(webhookDeliveries.status, 'pending'),
            ),
          )
          .returning();

        if (updated) {
          claimed.push(mapDelivery(updated));
        }
      }

      return claimed;
    });
  }

  async markDelivered(
    tenantId: string,
    deliveryId: string,
    at: Date,
  ): Promise<WebhookDelivery | null> {
    return this.transition(tenantId, deliveryId, {
      status: 'delivered',
      deliveredAt: at,
      lastError: null,
      updatedAt: at,
    });
  }

  async scheduleRetry(
    tenantId: string,
    deliveryId: string,
    input: ScheduleWebhookRetryInput,
  ): Promise<WebhookDelivery | null> {
    return this.transition(tenantId, deliveryId, {
      status: 'pending',
      nextAttemptAt: input.nextAttemptAt,
      lastError: input.error,
      updatedAt: input.at,
    });
  }

  async markFailed(
    tenantId: string,
    deliveryId: string,
    error: string,
    at: Date,
  ): Promise<WebhookDelivery | null> {
    return this.transition(tenantId, deliveryId, {
      status: 'failed',
      lastError: error,
      updatedAt: at,
    });
  }

  private async transition(
    tenantId: string,
    deliveryId: string,
    patch: Partial<typeof webhookDeliveries.$inferInsert>,
  ): Promise<WebhookDelivery | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .update(webhookDeliveries)
        .set(patch)
        .where(
          and(
            eq(webhookDeliveries.tenantId, tenantId),
            eq(webhookDeliveries.id, deliveryId),
            eq(webhookDeliveries.status, 'delivering'),
          ),
        )
        .returning();

      return row ? mapDelivery(row) : null;
    });
  }
}
