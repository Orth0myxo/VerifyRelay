import { describe, expect, it } from 'vitest';
import { InMemoryWebhookStore } from '../../../../src/infrastructure/database/adapters/in-memory/webhook.store.js';
import { AesGcmPayloadCipher } from '../../../../src/infrastructure/crypto/aes-gcm-payload-cipher.js';
import { OutboundWebhookService } from '../../../../src/modules/webhooks/webhook.service.js';
import { FakeHttpClient, jsonResponse, textResponse } from '../../../helpers/fake-http-client.js';

const now = new Date('2026-01-01T00:00:00.000Z');
const cipher = new AesGcmPayloadCipher(Buffer.alloc(32, 7));

function build(
  http = new FakeHttpClient(),
  options: { maxAttempts?: number; retryMaxSeconds?: number } = {},
) {
  let current = now;
  const store = new InMemoryWebhookStore();
  const service = new OutboundWebhookService({
    store,
    cipher,
    http,
    now: () => current,
    maxAttempts: options.maxAttempts ?? 3,
    retryBaseSeconds: 30,
    retryMaxSeconds: options.retryMaxSeconds ?? 3600,
    timeoutMs: 1000,
  });
  return {
    store,
    service,
    http,
    advance(seconds: number) {
      current = new Date(current.getTime() + seconds * 1000);
    },
  };
}

async function endpoint(service: OutboundWebhookService, tenantId = 'tenant-1') {
  return service.createEndpoint({
    tenantId,
    url: 'https://93.184.216.34/hooks/otp',
    description: 'test hook',
    secret: 'webhook-secret-value',
  });
}

describe('OutboundWebhookService', () => {
  it('creates an endpoint with an encrypted secret and returns the secret once', async () => {
    const { service, store } = build();
    const created = await endpoint(service);

    expect(created.secret).toBe('webhook-secret-value');
    expect(created.endpoint.url).toBe('https://93.184.216.34/hooks/otp');
    expect(created.endpoint.secretCiphertext).not.toContain('webhook-secret-value');
    await expect(store.listActiveEndpoints('tenant-1')).resolves.toHaveLength(1);
  });

  it('rejects unsafe endpoint URLs', async () => {
    const { service } = build();
    await expect(
      service.createEndpoint({ tenantId: 'tenant-1', url: 'http://93.184.216.34/hook' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      service.createEndpoint({ tenantId: 'tenant-1', url: 'https://127.0.0.1/hook' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      service.createEndpoint({
        tenantId: 'tenant-1',
        url: 'https://93.184.216.34/hook',
        secret: 'short',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('fans out an event to every active endpoint idempotently', async () => {
    const { service } = build();
    await endpoint(service);
    await service.createEndpoint({
      tenantId: 'tenant-1',
      url: 'https://93.184.216.35/hooks/otp',
      secret: 'another-secret-value',
    });

    const first = await service.publish({
      tenantId: 'tenant-1',
      type: 'otp.verified',
      key: 'event-1',
      data: { challengeId: 'c1' },
    });
    const second = await service.publish({
      tenantId: 'tenant-1',
      type: 'otp.verified',
      key: 'event-1',
      data: { challengeId: 'c1' },
    });

    expect(first.deliveries).toHaveLength(2);
    expect(first.deliveries.every((item) => item.created)).toBe(true);
    expect(second.deliveries.every((item) => !item.created)).toBe(true);
  });

  it('signs and delivers an event', async () => {
    const http = new FakeHttpClient(textResponse(204, ''));
    const { service } = build(http);
    const { secret } = await endpoint(service);
    await service.publish({
      tenantId: 'tenant-1',
      type: 'otp.verified',
      key: 'event-1',
      data: { challengeId: 'c1' },
    });

    const results = await service.processDue('tenant-1');

    expect(results[0]).toMatchObject({ status: 'delivered', attempts: 1 });
    const request = http.requests[0];
    expect(request?.url).toBe('https://93.184.216.34/hooks/otp');
    expect(request?.redirect).toBe('manual');
    expect(request?.headers?.['x-otp-event-type']).toBe('otp.verified');
    expect(request?.headers?.['x-otp-signature']).toContain('v1=');
    expect(request?.headers?.['x-otp-timestamp']).toBeDefined();
    expect(request?.body).toContain('"challengeId":"c1"');
    expect(secret).toBe('webhook-secret-value');
  });

  it('retries transient failures and eventually delivers', async () => {
    const http = new FakeHttpClient(jsonResponse(500, { error: 'boom' }), textResponse(200, 'ok'));
    const { service, advance } = build(http);
    await endpoint(service);
    const published = await service.publish({
      tenantId: 'tenant-1',
      type: 'otp.verified',
      key: 'event-1',
      data: {},
    });

    const first = await service.processDue('tenant-1');
    expect(first[0]).toMatchObject({ status: 'pending', attempts: 1 });

    const deliveryId = published.deliveries[0]!.delivery.id;
    const pending = await service.getDelivery('tenant-1', deliveryId);
    expect(pending?.nextAttemptAt.getTime()).toBe(now.getTime() + 30_000);

    advance(31);
    const second = await service.processDue('tenant-1');
    expect(second[0]).toMatchObject({ status: 'delivered', attempts: 2 });
  });

  it('clamps Retry-After to the configured maximum', async () => {
    const http = new FakeHttpClient(
      { status: 503, headers: { 'retry-after': '99999' }, body: '' },
      { status: 503, headers: {}, body: '' },
    );
    const { service, advance } = build(http, { retryMaxSeconds: 60 });
    await endpoint(service);
    const published = await service.publish({
      tenantId: 'tenant-1',
      type: 'otp.verified',
      key: 'event-1',
      data: {},
    });

    await service.processDue('tenant-1');

    const deliveryId = published.deliveries[0]!.delivery.id;
    const pending = await service.getDelivery('tenant-1', deliveryId);
    expect(pending?.nextAttemptAt.getTime()).toBe(now.getTime() + 60_000);
    advance(60);
    const second = await service.processDue('tenant-1');
    expect(second[0]).toMatchObject({ status: 'pending' });
  });

  it('fails permanent 4xx responses without retrying', async () => {
    const http = new FakeHttpClient(jsonResponse(400, { error: 'bad' }));
    const { service } = build(http);
    await endpoint(service);
    await service.publish({ tenantId: 'tenant-1', type: 'otp.verified', key: 'e', data: {} });

    const results = await service.processDue('tenant-1');
    expect(results[0]).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('honours the retry budget', async () => {
    const http = new FakeHttpClient(jsonResponse(503, {}));
    const { service } = build(http, { maxAttempts: 1 });
    await endpoint(service);
    await service.publish({ tenantId: 'tenant-1', type: 'otp.verified', key: 'e', data: {} });

    const results = await service.processDue('tenant-1');
    expect(results[0]).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('fails deliveries for disabled endpoints', async () => {
    const { service } = build();
    const created = await endpoint(service);
    await service.publish({ tenantId: 'tenant-1', type: 'otp.verified', key: 'e', data: {} });
    await service.disableEndpoint('tenant-1', created.endpoint.id);

    const results = await service.processDue('tenant-1');
    expect(results[0]).toMatchObject({ status: 'failed' });
  });

  it('does not publish to another tenant', async () => {
    const { service } = build();
    await endpoint(service, 'tenant-1');

    const result = await service.publish({
      tenantId: 'tenant-2',
      type: 'otp.verified',
      key: 'e',
      data: {},
    });
    expect(result.deliveries).toEqual([]);
  });
});
