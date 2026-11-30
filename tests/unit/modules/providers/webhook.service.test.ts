import { describe, expect, it } from 'vitest';
import { InMemoryDeliveryStore } from '../../../../src/infrastructure/database/adapters/in-memory/delivery.store.js';
import type { DeliveryStore } from '../../../../src/infrastructure/database/interfaces/delivery-store.js';
import type {
  DeliveryEvent,
  DeliveryEventPublisher,
} from '../../../../src/modules/delivery/events.js';
import type { DeliveryRecord } from '../../../../src/modules/delivery/types.js';
import { ProviderRegistry } from '../../../../src/modules/providers/registry.js';
import type {
  Provider,
  ProviderWebhookRequest,
  ValidatedProviderEvent,
} from '../../../../src/modules/providers/types.js';
import { ProviderWebhookService } from '../../../../src/modules/providers/webhook.service.js';

class StubProvider implements Provider {
  readonly name = 'stub';
  event: ValidatedProviderEvent | null = null;
  calls = 0;

  async sendMessage(): Promise<never> {
    throw new Error('not used');
  }

  async getMessageStatus(): Promise<never> {
    throw new Error('not used');
  }

  async validateWebhook(_request: ProviderWebhookRequest): Promise<ValidatedProviderEvent | null> {
    this.calls += 1;
    return this.event;
  }

  normalizeResponse(): never {
    throw new Error('not used');
  }
}

class SyntheticLookupStore extends InMemoryDeliveryStore {
  constructor(
    private readonly lookupId: string,
    private readonly providerMessageId: string,
  ) {
    super();
  }

  override async findByProviderMessageId(
    tenantId: string,
    _provider: string,
    providerMessageId: string,
  ): Promise<DeliveryRecord | null> {
    if (providerMessageId !== this.providerMessageId) {
      return null;
    }
    const record = await this.findById(tenantId, this.lookupId);
    return record ? { ...record, providerMessageId } : null;
  }
}

const now = new Date('2026-01-01T00:00:00.000Z');
const later = new Date('2026-01-01T00:01:00.000Z');

async function seedDelivery(
  store: DeliveryStore,
  id = 'delivery-1',
  providerMessageId: string | null = 'pm-1',
): Promise<DeliveryRecord> {
  await store.create({
    id,
    tenantId: 'tenant-1',
    challengeId: 'challenge-1',
    channel: 'sms',
    provider: 'stub',
    idempotencyKey: `idem-${id}`,
    codeVersion: 1,
    codeExpiresAt: new Date('2026-01-01T00:10:00.000Z'),
    maxAttempts: 3,
    now,
  });

  if (providerMessageId) {
    await store.markProcessing('tenant-1', id, now);
    await store.markAccepted('tenant-1', id, { providerMessageId, at: now });
  }

  const record = await store.findById('tenant-1', id);
  if (!record) {
    throw new Error('seed failed');
  }
  return record;
}

function buildService(
  provider: StubProvider,
  store: DeliveryStore,
  options: {
    events?: DeliveryEventPublisher | null;
    onEventError?: (error: unknown, event: DeliveryEvent) => void;
  } = {},
): ProviderWebhookService {
  return new ProviderWebhookService({
    providers: new ProviderRegistry([provider]),
    deliveries: store,
    now: () => later,
    events: options.events ?? null,
    onEventError: options.onEventError,
  });
}

class RecordingPublisher implements DeliveryEventPublisher {
  readonly events: DeliveryEvent[] = [];
  fail = false;

  async publish(event: DeliveryEvent): Promise<void> {
    if (this.fail) {
      throw new Error('publish failed');
    }
    this.events.push(event);
  }
}

const webhookRequest: ProviderWebhookRequest = { headers: {}, body: {} };

describe('ProviderWebhookService', () => {
  it('reconciles a delivered event', async () => {
    const store = new InMemoryDeliveryStore();
    await seedDelivery(store);
    const provider = new StubProvider();
    provider.event = {
      providerMessageId: 'pm-1',
      status: 'delivered',
      occurredAt: later,
    };

    const result = await buildService(provider, store).handle({
      tenantId: 'tenant-1',
      provider: 'stub',
      request: webhookRequest,
    });

    expect(result).toEqual({ deliveryId: 'delivery-1', status: 'delivered', changed: true });
    const record = await store.findById('tenant-1', 'delivery-1');
    expect(record?.deliveredAt).toEqual(later);
  });

  it('publishes a delivered event after reconciling the provider status', async () => {
    const store = new InMemoryDeliveryStore();
    await seedDelivery(store);
    const provider = new StubProvider();
    provider.event = { providerMessageId: 'pm-1', status: 'delivered', occurredAt: later };
    const publisher = new RecordingPublisher();

    await buildService(provider, store, { events: publisher }).handle({
      tenantId: 'tenant-1',
      provider: 'stub',
      request: webhookRequest,
    });

    expect(publisher.events).toHaveLength(1);
    expect(publisher.events[0]).toMatchObject({
      deliveryId: 'delivery-1',
      state: 'delivered',
      type: 'otp.delivery.delivered',
      key: 'delivery:delivery-1:delivered',
    });
    expect(JSON.stringify(publisher.events[0])).not.toContain('+15551234567');
  });

  it('publishes each durable transition when a sent event accepts a queued delivery', async () => {
    const store = new SyntheticLookupStore('delivery-2', 'pm-2');
    await seedDelivery(store, 'delivery-2', null);
    const provider = new StubProvider();
    provider.event = { providerMessageId: 'pm-2', status: 'sent', occurredAt: later };
    const publisher = new RecordingPublisher();

    await buildService(provider, store, { events: publisher }).handle({
      tenantId: 'tenant-1',
      provider: 'stub',
      request: webhookRequest,
    });

    expect(publisher.events.map((event) => event.type)).toEqual([
      'otp.delivery.accepted',
      'otp.delivery.sent',
    ]);
  });

  it('does not fail reconciliation when the event publisher fails', async () => {
    const store = new InMemoryDeliveryStore();
    await seedDelivery(store);
    const provider = new StubProvider();
    provider.event = { providerMessageId: 'pm-1', status: 'delivered', occurredAt: later };
    const publisher = new RecordingPublisher();
    publisher.fail = true;
    const errors: unknown[] = [];

    const result = await buildService(provider, store, {
      events: publisher,
      onEventError: (error) => errors.push(error),
    }).handle({
      tenantId: 'tenant-1',
      provider: 'stub',
      request: webhookRequest,
    });

    expect(result).toMatchObject({ status: 'delivered', changed: true });
    expect(errors).toHaveLength(1);
  });
  it('is idempotent for duplicate terminal events', async () => {
    const store = new InMemoryDeliveryStore();
    await seedDelivery(store);
    const provider = new StubProvider();
    provider.event = { providerMessageId: 'pm-1', status: 'delivered', occurredAt: later };
    const service = buildService(provider, store);

    await service.handle({ tenantId: 'tenant-1', provider: 'stub', request: webhookRequest });
    const second = await service.handle({
      tenantId: 'tenant-1',
      provider: 'stub',
      request: webhookRequest,
    });

    expect(second).toEqual({ deliveryId: 'delivery-1', status: 'delivered', changed: false });
  });

  it('accepts a delivery that is still queued when a sent event arrives', async () => {
    const store = new SyntheticLookupStore('delivery-2', 'pm-2');
    await seedDelivery(store, 'delivery-2', null);
    const provider = new StubProvider();
    provider.event = { providerMessageId: 'pm-2', status: 'sent', occurredAt: later };

    const result = await buildService(provider, store).handle({
      tenantId: 'tenant-1',
      provider: 'stub',
      request: webhookRequest,
    });

    expect(result.status).toBe('sent');
    const record = await store.findById('tenant-1', 'delivery-2');
    expect(record?.providerMessageId).toBe('pm-2');
    expect(record?.state).toBe('sent');
  });

  it('records a failed event', async () => {
    const store = new InMemoryDeliveryStore();
    await seedDelivery(store);
    const provider = new StubProvider();
    provider.event = { providerMessageId: 'pm-1', status: 'failed', occurredAt: later };

    const result = await buildService(provider, store).handle({
      tenantId: 'tenant-1',
      provider: 'stub',
      request: webhookRequest,
    });

    expect(result.status).toBe('failed');
    const record = await store.findById('tenant-1', 'delivery-1');
    expect(record?.failureCode).toBe('provider_failed');
  });

  it('marks an ambiguous status as unknown', async () => {
    const store = new SyntheticLookupStore('delivery-3', 'pm-3');
    await seedDelivery(store, 'delivery-3', null);
    await store.markProcessing('tenant-1', 'delivery-3', now);
    const provider = new StubProvider();
    provider.event = { providerMessageId: 'pm-3', status: 'unknown', occurredAt: later };

    const result = await buildService(provider, store).handle({
      tenantId: 'tenant-1',
      provider: 'stub',
      request: webhookRequest,
    });

    expect(result.status).toBe('unknown');
  });

  it('reconciles an unknown delivery when a delivered callback arrives', async () => {
    const store = new InMemoryDeliveryStore();
    await seedDelivery(store);
    await store.markUnknown('tenant-1', 'delivery-1', {
      code: 'provider_unknown',
      reason: 'ambiguous',
      at: now,
    });
    const provider = new StubProvider();
    provider.event = { providerMessageId: 'pm-1', status: 'delivered', occurredAt: later };

    const result = await buildService(provider, store).handle({
      tenantId: 'tenant-1',
      provider: 'stub',
      request: webhookRequest,
    });

    expect(result).toMatchObject({ status: 'delivered', changed: true });
    const record = await store.findById('tenant-1', 'delivery-1');
    expect(record?.state).toBe('delivered');
    expect(record?.failureCode).toBe('provider_unknown');
  });

  it('reconciles an unknown delivery when a failed callback arrives', async () => {
    const store = new InMemoryDeliveryStore();
    await seedDelivery(store);
    await store.markUnknown('tenant-1', 'delivery-1', {
      code: 'provider_unknown',
      reason: 'ambiguous',
      at: now,
    });
    const provider = new StubProvider();
    provider.event = { providerMessageId: 'pm-1', status: 'failed', occurredAt: later };

    const result = await buildService(provider, store).handle({
      tenantId: 'tenant-1',
      provider: 'stub',
      request: webhookRequest,
    });

    expect(result).toMatchObject({ status: 'failed', changed: true });
  });

  it('allows a retry when applying an event throws', async () => {
    class FlakyStore extends InMemoryDeliveryStore {
      private failures = 1;

      override async markDelivered(
        tenantId: string,
        deliveryId: string,
        at: Date,
      ): Promise<DeliveryRecord | null> {
        if (this.failures > 0) {
          this.failures -= 1;
          throw new Error('temporary database failure');
        }
        return super.markDelivered(tenantId, deliveryId, at);
      }
    }

    const store = new FlakyStore();
    await seedDelivery(store);
    const provider = new StubProvider();
    provider.event = { providerMessageId: 'pm-1', status: 'delivered', occurredAt: later };
    const service = buildService(provider, store);

    await expect(
      service.handle({ tenantId: 'tenant-1', provider: 'stub', request: webhookRequest }),
    ).rejects.toThrow('temporary database failure');

    const retried = await service.handle({
      tenantId: 'tenant-1',
      provider: 'stub',
      request: webhookRequest,
    });
    expect(retried).toMatchObject({ status: 'delivered', changed: true });
  });

  it('rejects unknown providers and invalid signatures', async () => {
    const store = new InMemoryDeliveryStore();
    await seedDelivery(store);
    const provider = new StubProvider();
    const service = buildService(provider, store);

    await expect(
      service.handle({ tenantId: 'tenant-1', provider: 'missing', request: webhookRequest }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });

    provider.event = null;
    await expect(
      service.handle({ tenantId: 'tenant-1', provider: 'stub', request: webhookRequest }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED', statusCode: 401 });
  });

  it('rejects stale provider events outside the replay window', async () => {
    const store = new InMemoryDeliveryStore();
    await seedDelivery(store);
    const provider = new StubProvider();
    provider.event = {
      providerMessageId: 'pm-1',
      status: 'delivered',
      occurredAt: new Date(later.getTime() - 2 * 60 * 60 * 1000),
    };

    await expect(
      buildService(provider, store).handle({
        tenantId: 'tenant-1',
        provider: 'stub',
        request: webhookRequest,
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED', statusCode: 401 });
  });

  it('rejects events for unknown deliveries', async () => {
    const store = new InMemoryDeliveryStore();
    await seedDelivery(store);
    const provider = new StubProvider();
    provider.event = { providerMessageId: 'unknown-pm', status: 'delivered', occurredAt: later };

    await expect(
      buildService(provider, store).handle({
        tenantId: 'tenant-1',
        provider: 'stub',
        request: webhookRequest,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
