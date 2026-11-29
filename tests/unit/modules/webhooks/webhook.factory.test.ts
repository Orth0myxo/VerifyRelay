import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../../../src/config/env.js';
import { InMemoryWebhookStore } from '../../../../src/infrastructure/database/adapters/in-memory/webhook.store.js';
import { createQueueEncryptionKey } from '../../../../src/infrastructure/crypto/aes-gcm-payload-cipher.js';
import { createOutboundWebhookService } from '../../../../src/modules/webhooks/webhook.factory.js';
import { FakeHttpClient } from '../../../helpers/fake-http-client.js';

describe('createOutboundWebhookService', () => {
  it('returns null without an encryption key', () => {
    expect(
      createOutboundWebhookService(loadEnv({}), { store: new InMemoryWebhookStore() }),
    ).toBeNull();
  });

  it('rejects an invalid encryption key', () => {
    expect(() =>
      createOutboundWebhookService(loadEnv({ WEBHOOK_ENCRYPTION_KEY: 'too-short' }), {
        store: new InMemoryWebhookStore(),
      }),
    ).toThrow(/32 bytes/);
  });

  it('builds a service with allowlist and insecure mode', async () => {
    const service = createOutboundWebhookService(
      loadEnv({
        WEBHOOK_ENCRYPTION_KEY: createQueueEncryptionKey(),
        WEBHOOK_ALLOWED_HOSTS: '93.184.216.34, example.com',
        WEBHOOK_ALLOW_INSECURE: 'true',
      }),
      { store: new InMemoryWebhookStore(), http: new FakeHttpClient() },
    );

    expect(service).not.toBeNull();
    await expect(
      service!.createEndpoint({ tenantId: 'tenant-1', url: 'http://93.184.216.34/hook' }),
    ).resolves.toMatchObject({ endpoint: { tenantId: 'tenant-1' } });
    await expect(
      service!.createEndpoint({ tenantId: 'tenant-1', url: 'https://evil.test/hook' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
