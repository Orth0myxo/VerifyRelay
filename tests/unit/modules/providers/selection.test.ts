import { describe, expect, it } from 'vitest';
import { ProviderRegistry } from '../../../../src/modules/providers/registry.js';
import { selectSmsProviderName } from '../../../../src/modules/providers/selection.js';
import type { Provider } from '../../../../src/modules/providers/types.js';

const config = {
  smsEnabled: true,
  primaryProvider: 'termii',
  secondaryProvider: 'africastalking',
  fallbackEnabled: true,
};

describe('selectSmsProviderName', () => {
  it('prefers the primary provider', () => {
    expect(selectSmsProviderName(config, ['termii', 'africastalking'])).toBe('termii');
  });

  it('honours an explicit provider when available', () => {
    expect(selectSmsProviderName(config, ['termii', 'africastalking'], 'africastalking')).toBe(
      'africastalking',
    );
  });

  it('rejects an explicit provider that is not available', () => {
    expect(selectSmsProviderName(config, ['termii'], 'africastalking')).toBeNull();
  });

  it('falls back only when fallback is enabled', () => {
    expect(selectSmsProviderName(config, ['africastalking'])).toBe('africastalking');
    expect(
      selectSmsProviderName({ ...config, fallbackEnabled: false }, ['africastalking']),
    ).toBeNull();
  });

  it('returns null when SMS is disabled or nothing matches', () => {
    expect(selectSmsProviderName({ ...config, smsEnabled: false }, ['termii'])).toBeNull();
    expect(selectSmsProviderName(config, ['other'])).toBeNull();
  });
});

describe('ProviderRegistry', () => {
  function fakeProvider(name: string): Provider {
    return {
      name,
      sendMessage: async () => ({ outcome: 'unknown', code: 'stub', message: 'stub' }),
      getMessageStatus: async () => ({ status: 'unknown' }),
      validateWebhook: async () => null,
      normalizeResponse: () => ({ outcome: 'unknown', code: 'stub', message: 'stub' }),
    };
  }

  it('indexes providers by name', () => {
    const registry = new ProviderRegistry([fakeProvider('a'), fakeProvider('b')]);
    expect(registry.names().sort()).toEqual(['a', 'b']);
    expect(registry.get('a')?.name).toBe('a');
    expect(registry.has('missing')).toBe(false);
    expect(registry.list()).toHaveLength(2);
  });
});
