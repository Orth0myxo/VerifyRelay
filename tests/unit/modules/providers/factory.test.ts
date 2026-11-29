import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../../../src/config/env.js';
import { createProviderRegistry } from '../../../../src/modules/providers/factory.js';
import { FakeHttpClient } from '../../../helpers/fake-http-client.js';

describe('createProviderRegistry', () => {
  it('registers nothing when no provider credentials are configured', () => {
    const registry = createProviderRegistry(loadEnv({}), { http: new FakeHttpClient() });
    expect(registry.names()).toEqual([]);
  });

  it('registers Termii when its API key is present', () => {
    const registry = createProviderRegistry(
      loadEnv({ TERMII_API_KEY: 'key', TERMII_SENDER_ID: 'OTP' }),
      { http: new FakeHttpClient() },
    );
    expect(registry.names()).toEqual(['termii']);
  });

  it("registers Africa's Talking only when both key and username are present", () => {
    const partial = createProviderRegistry(loadEnv({ AFRICASTALKING_API_KEY: 'key' }), {
      http: new FakeHttpClient(),
    });
    expect(partial.names()).toEqual([]);

    const complete = createProviderRegistry(
      loadEnv({ AFRICASTALKING_API_KEY: 'key', AFRICASTALKING_USERNAME: 'user' }),
      { http: new FakeHttpClient() },
    );
    expect(complete.names()).toEqual(['africastalking']);
  });

  it('registers both providers with a shared HTTP client', () => {
    const registry = createProviderRegistry(
      loadEnv({
        TERMII_API_KEY: 'termii-key',
        AFRICASTALKING_API_KEY: 'at-key',
        AFRICASTALKING_USERNAME: 'at-user',
      }),
      { http: new FakeHttpClient(), timeoutMs: 500 },
    );
    expect(registry.names().sort()).toEqual(['africastalking', 'termii']);
  });
});
