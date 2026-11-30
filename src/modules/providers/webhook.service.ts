import type { DeliveryStore } from '../../infrastructure/database/interfaces/delivery-store.js';
import { notFound, unauthorized } from '../../shared/errors/index.js';
import { publishDeliveryEvent } from '../delivery/events.js';
import type { DeliveryEventErrorHandler, DeliveryEventPublisher } from '../delivery/events.js';
import type { DeliveryRecord, DeliveryState } from '../delivery/types.js';
import type { ProviderRegistry } from './registry.js';
import { redactProviderResponse } from './redaction.js';
import { InMemoryReplayGuard } from './replay-guard.js';
import type { ReplayGuard } from './replay-guard.js';
import type { ProviderWebhookRequest, ValidatedProviderEvent } from './types.js';

export interface ProviderWebhookServiceOptions {
  providers: ProviderRegistry;
  deliveries: DeliveryStore;
  now?: () => Date;
  replayGuard?: ReplayGuard;
  maxEventAgeSeconds?: number;
  replayTtlSeconds?: number;
  events?: DeliveryEventPublisher | null;
  onEventError?: DeliveryEventErrorHandler;
}

export interface ProviderWebhookInput {
  tenantId: string;
  provider: string;
  request: ProviderWebhookRequest;
}

export interface ProviderWebhookResult {
  deliveryId: string;
  status: DeliveryState;
  changed: boolean;
}

export class ProviderWebhookService {
  private readonly providers: ProviderRegistry;
  private readonly deliveries: DeliveryStore;
  private readonly now: () => Date;
  private readonly replayGuard: ReplayGuard;
  private readonly maxEventAgeSeconds: number;
  private readonly replayTtlSeconds: number;
  private readonly events: DeliveryEventPublisher | null;
  private readonly onEventError: DeliveryEventErrorHandler | undefined;

  constructor(options: ProviderWebhookServiceOptions) {
    this.providers = options.providers;
    this.deliveries = options.deliveries;
    this.now = options.now ?? (() => new Date());
    this.replayGuard = options.replayGuard ?? new InMemoryReplayGuard();
    this.maxEventAgeSeconds = options.maxEventAgeSeconds ?? 3600;
    this.replayTtlSeconds = options.replayTtlSeconds ?? 3600;
    this.events = options.events ?? null;
    this.onEventError = options.onEventError;
  }

  async handle(input: ProviderWebhookInput): Promise<ProviderWebhookResult> {
    const provider = this.providers.get(input.provider);
    if (!provider) {
      throw notFound('Provider not found');
    }

    const event = await provider.validateWebhook(input.request);
    if (!event) {
      throw unauthorized('Invalid provider webhook signature');
    }

    const delivery = await this.deliveries.findByProviderMessageId(
      input.tenantId,
      input.provider,
      event.providerMessageId,
    );
    if (!delivery) {
      throw notFound('Delivery not found');
    }

    const now = this.now();
    const ageSeconds = (now.getTime() - event.occurredAt.getTime()) / 1000;
    if (ageSeconds > this.maxEventAgeSeconds) {
      throw unauthorized('Stale provider webhook');
    }

    const replayKey = [
      input.tenantId,
      input.provider,
      event.providerMessageId,
      event.status,
      event.occurredAt.toISOString(),
    ].join(':');
    const replayed = await this.replayGuard.checkAndRemember(
      replayKey,
      new Date(now.getTime() + this.replayTtlSeconds * 1000),
      now,
    );
    if (replayed) {
      return { deliveryId: delivery.id, status: delivery.state, changed: false };
    }

    let changes: DeliveryRecord[];
    try {
      changes = await this.applyEvent(delivery, event);
    } catch (error) {
      await this.replayGuard.forget(replayKey);
      throw error;
    }

    for (const record of changes) {
      await publishDeliveryEvent(this.events, this.onEventError, record);
    }

    const latest = (await this.deliveries.findById(input.tenantId, delivery.id)) ?? delivery;
    return { deliveryId: delivery.id, status: latest.state, changed: changes.length > 0 };
  }

  private async applyEvent(
    delivery: DeliveryRecord,
    event: ValidatedProviderEvent,
  ): Promise<DeliveryRecord[]> {
    const at = event.occurredAt ?? this.now();
    const tenantId = delivery.tenantId;
    const deliveryId = delivery.id;

    switch (event.status) {
      case 'accepted': {
        const accepted = await this.ensureAccepted(delivery, event, at);
        return accepted?.changed ? [accepted.record] : [];
      }
      case 'sent': {
        const accepted = await this.ensureAccepted(delivery, event, at);
        if (!accepted) {
          return [];
        }
        const changes = accepted.changed ? [accepted.record] : [];
        const sent = await this.deliveries.markSent(tenantId, deliveryId, at);
        if (sent) {
          changes.push(sent);
        }
        return changes;
      }
      case 'delivered': {
        const accepted = await this.ensureAccepted(delivery, event, at);
        if (!accepted) {
          return [];
        }
        const changes = accepted.changed ? [accepted.record] : [];
        const delivered = await this.deliveries.markDelivered(tenantId, deliveryId, at);
        if (delivered) {
          changes.push(delivered);
        }
        return changes;
      }
      case 'failed': {
        const failed = await this.deliveries.markFailed(tenantId, deliveryId, {
          code: 'provider_failed',
          reason: 'Provider reported delivery failure',
          at,
        });
        return failed ? [failed] : [];
      }
      case 'unknown': {
        if (delivery.state === 'queued') {
          await this.deliveries.markProcessing(tenantId, deliveryId, at);
        }
        const unknown = await this.deliveries.markUnknown(tenantId, deliveryId, {
          code: 'provider_unknown',
          reason: 'Provider reported an unknown status',
          at,
        });
        return unknown ? [unknown] : [];
      }
    }
  }

  private async ensureAccepted(
    delivery: DeliveryRecord,
    event: ValidatedProviderEvent,
    at: Date,
  ): Promise<{ record: DeliveryRecord; changed: boolean } | null> {
    if (
      delivery.state === 'accepted' ||
      delivery.state === 'sent' ||
      delivery.state === 'delivered'
    ) {
      return { record: delivery, changed: false };
    }

    if (delivery.state === 'queued') {
      const processing = await this.deliveries.markProcessing(delivery.tenantId, delivery.id, at);
      if (!processing) {
        return null;
      }
    }

    const accepted = await this.deliveries.markAccepted(delivery.tenantId, delivery.id, {
      providerMessageId: event.providerMessageId,
      providerResponse: redactProviderResponse(event.response),
      at,
    });
    return accepted ? { record: accepted, changed: true } : null;
  }
}
