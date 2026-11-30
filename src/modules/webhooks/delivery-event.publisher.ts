import type { DeliveryEvent, DeliveryEventPublisher } from '../delivery/events.js';
import type { OutboundWebhookService } from './webhook.service.js';

export class WebhookDeliveryEventPublisher implements DeliveryEventPublisher {
  constructor(private readonly webhooks: Pick<OutboundWebhookService, 'publish'>) {}

  async publish(event: DeliveryEvent): Promise<void> {
    await this.webhooks.publish({
      tenantId: event.tenantId,
      type: event.type,
      key: event.key,
      data: {
        deliveryId: event.deliveryId,
        challengeId: event.challengeId,
        channel: event.channel,
        provider: event.provider,
        state: event.state,
        attempt: event.attempt,
        ...(event.failureCode ? { failureCode: event.failureCode } : {}),
        occurredAt: event.occurredAt.toISOString(),
      },
    });
  }
}
