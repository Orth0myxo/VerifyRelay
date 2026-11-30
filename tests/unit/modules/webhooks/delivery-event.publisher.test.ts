import { describe, expect, it } from 'vitest';
import type { DeliveryEvent } from '../../../../src/modules/delivery/events.js';
import { WebhookDeliveryEventPublisher } from '../../../../src/modules/webhooks/delivery-event.publisher.js';
import type { PublishWebhookEventInput } from '../../../../src/modules/webhooks/webhook.service.js';

describe('WebhookDeliveryEventPublisher', () => {
  it('maps a delivery event to a minimal webhook event', async () => {
    const published: PublishWebhookEventInput[] = [];
    const publisher = new WebhookDeliveryEventPublisher({
      publish: async (input) => {
        published.push(input);
        return { eventId: 'evt_1', deliveries: [] };
      },
    });
    const occurredAt = new Date('2026-01-01T00:00:05.000Z');
    const event: DeliveryEvent = {
      tenantId: 'tenant-a',
      deliveryId: 'dlv_1',
      challengeId: 'ch_1',
      channel: 'sms',
      provider: 'termii',
      state: 'failed',
      type: 'otp.delivery.failed',
      key: 'delivery:dlv_1:failed',
      attempt: 2,
      failureCode: 'provider_failed',
      occurredAt,
    };

    await publisher.publish(event);

    expect(published).toEqual([
      {
        tenantId: 'tenant-a',
        type: 'otp.delivery.failed',
        key: 'delivery:dlv_1:failed',
        data: {
          deliveryId: 'dlv_1',
          challengeId: 'ch_1',
          channel: 'sms',
          provider: 'termii',
          state: 'failed',
          attempt: 2,
          failureCode: 'provider_failed',
          occurredAt: '2026-01-01T00:00:05.000Z',
        },
      },
    ]);
    expect(JSON.stringify(published)).not.toContain('+15551234567');
  });
});
