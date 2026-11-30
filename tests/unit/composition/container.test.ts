import { describe, expect, it } from 'vitest';
import { createContainer } from '../../../src/composition/container.js';
import { loadEnv } from '../../../src/config/env.js';
import { createQueueEncryptionKey } from '../../../src/infrastructure/crypto/aes-gcm-payload-cipher.js';

function env(overrides: Record<string, string> = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    OTP_HASH_PEPPER: 'test-pepper-at-least-16-chars',
    QUEUE_ENCRYPTION_KEY: createQueueEncryptionKey(),
    ...overrides,
  });
}

describe('runtime container', () => {
  it('builds in-memory services without PostgreSQL or Redis', async () => {
    const container = createContainer(env());

    expect(container.database).toBeUndefined();
    expect(container.redis).toBeUndefined();
    expect(container.appServices.otp).toBeDefined();
    expect(container.appServices.delivery).toBeDefined();
    expect(container.telegram).toBeNull();
    expect(container.outboundWebhooks).toBeNull();

    await container.close();
  });

  it('requires the OTP pepper and queue encryption key', () => {
    expect(() =>
      createContainer(
        loadEnv({
          NODE_ENV: 'test',
          QUEUE_ENCRYPTION_KEY: createQueueEncryptionKey(),
        }),
      ),
    ).toThrow(/OTP_HASH_PEPPER/);

    expect(() =>
      createContainer(
        loadEnv({ NODE_ENV: 'test', OTP_HASH_PEPPER: 'test-pepper-at-least-16-chars' }),
      ),
    ).toThrow(/QUEUE_ENCRYPTION_KEY/);
  });
});
