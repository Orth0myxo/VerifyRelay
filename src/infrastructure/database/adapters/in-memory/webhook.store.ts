import type {
  CreateWebhookDeliveryInput,
  CreateWebhookDeliveryResult,
  CreateWebhookEndpointInput,
  ScheduleWebhookRetryInput,
  WebhookDelivery,
  WebhookEndpoint,
} from '../../../../modules/webhooks/types.js';
import type { WebhookStore } from '../../interfaces/webhook-store.js';

function cloneEndpoint(endpoint: WebhookEndpoint): WebhookEndpoint {
  return { ...endpoint };
}

function cloneDelivery(delivery: WebhookDelivery): WebhookDelivery {
  return { ...delivery };
}

export class InMemoryWebhookStore implements WebhookStore {
  private readonly endpoints = new Map<string, WebhookEndpoint>();
  private readonly deliveries = new Map<string, WebhookDelivery>();
  private readonly deliveryKeys = new Map<string, string>();

  async createEndpoint(input: CreateWebhookEndpointInput): Promise<WebhookEndpoint> {
    const endpoint: WebhookEndpoint = {
      id: input.id,
      tenantId: input.tenantId,
      url: input.url,
      description: input.description ?? null,
      secretCiphertext: input.secretCiphertext,
      status: 'active',
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.endpoints.set(endpoint.id, endpoint);
    return cloneEndpoint(endpoint);
  }

  async findEndpoint(tenantId: string, endpointId: string): Promise<WebhookEndpoint | null> {
    const endpoint = this.endpoints.get(endpointId);
    return endpoint && endpoint.tenantId === tenantId ? cloneEndpoint(endpoint) : null;
  }

  async listActiveEndpoints(tenantId: string): Promise<WebhookEndpoint[]> {
    return [...this.endpoints.values()]
      .filter((endpoint) => endpoint.tenantId === tenantId && endpoint.status === 'active')
      .map(cloneEndpoint);
  }

  async disableEndpoint(
    tenantId: string,
    endpointId: string,
    at: Date,
  ): Promise<WebhookEndpoint | null> {
    const endpoint = this.endpoints.get(endpointId);
    if (!endpoint || endpoint.tenantId !== tenantId || endpoint.status !== 'active') {
      return null;
    }
    endpoint.status = 'disabled';
    endpoint.updatedAt = at;
    return cloneEndpoint(endpoint);
  }

  async createDelivery(input: CreateWebhookDeliveryInput): Promise<CreateWebhookDeliveryResult> {
    const key = `${input.tenantId}:${input.endpointId}:${input.eventKey}`;
    const existingId = this.deliveryKeys.get(key);
    if (existingId) {
      const existing = this.deliveries.get(existingId);
      if (!existing) {
        throw new Error('Webhook delivery index is inconsistent');
      }
      return { delivery: cloneDelivery(existing), created: false };
    }

    const delivery: WebhookDelivery = {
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
    };
    this.deliveries.set(delivery.id, delivery);
    this.deliveryKeys.set(key, delivery.id);
    return { delivery: cloneDelivery(delivery), created: true };
  }

  async listDueTenantIds(now: Date, limit: number): Promise<string[]> {
    const tenantIds = new Set<string>();
    for (const delivery of this.deliveries.values()) {
      if (delivery.status === 'pending' && delivery.nextAttemptAt.getTime() <= now.getTime()) {
        tenantIds.add(delivery.tenantId);
        if (tenantIds.size >= limit) {
          break;
        }
      }
    }
    return [...tenantIds];
  }

  async findDelivery(tenantId: string, deliveryId: string): Promise<WebhookDelivery | null> {
    const delivery = this.deliveries.get(deliveryId);
    return delivery && delivery.tenantId === tenantId ? cloneDelivery(delivery) : null;
  }

  async claimDue(tenantId: string, now: Date, limit: number): Promise<WebhookDelivery[]> {
    const due = [...this.deliveries.values()]
      .filter(
        (delivery) =>
          delivery.tenantId === tenantId &&
          delivery.status === 'pending' &&
          delivery.nextAttemptAt.getTime() <= now.getTime(),
      )
      .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())
      .slice(0, limit);

    return due.map((delivery) => {
      delivery.status = 'delivering';
      delivery.attempts += 1;
      delivery.updatedAt = now;
      return cloneDelivery(delivery);
    });
  }

  async markDelivered(
    tenantId: string,
    deliveryId: string,
    at: Date,
  ): Promise<WebhookDelivery | null> {
    return this.transition(tenantId, deliveryId, ['delivering'], (delivery) => ({
      ...delivery,
      status: 'delivered',
      deliveredAt: at,
      lastError: null,
      updatedAt: at,
    }));
  }

  async scheduleRetry(
    tenantId: string,
    deliveryId: string,
    input: ScheduleWebhookRetryInput,
  ): Promise<WebhookDelivery | null> {
    return this.transition(tenantId, deliveryId, ['delivering'], (delivery) => ({
      ...delivery,
      status: 'pending',
      nextAttemptAt: input.nextAttemptAt,
      lastError: input.error,
      updatedAt: input.at,
    }));
  }

  async markFailed(
    tenantId: string,
    deliveryId: string,
    error: string,
    at: Date,
  ): Promise<WebhookDelivery | null> {
    return this.transition(tenantId, deliveryId, ['delivering'], (delivery) => ({
      ...delivery,
      status: 'failed',
      lastError: error,
      updatedAt: at,
    }));
  }

  private transition(
    tenantId: string,
    deliveryId: string,
    allowedFrom: readonly WebhookDelivery['status'][],
    patch: (delivery: WebhookDelivery) => WebhookDelivery,
  ): WebhookDelivery | null {
    const delivery = this.deliveries.get(deliveryId);
    if (!delivery || delivery.tenantId !== tenantId || !allowedFrom.includes(delivery.status)) {
      return null;
    }
    const updated = patch(delivery);
    this.deliveries.set(deliveryId, updated);
    return cloneDelivery(updated);
  }
}
