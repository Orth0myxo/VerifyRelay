import { describe, expect, it } from 'vitest';
import {
  SafeWebhookHttpClient,
  createPinnedLookup,
  resolveWebhookTarget,
  type WebhookTarget,
} from '../../../../src/modules/webhooks/safe-http-client.js';

const publicAddress = { address: '93.184.216.34', family: 4 };

describe('resolveWebhookTarget', () => {
  it('selects the validated address that will be pinned', async () => {
    const target = await resolveWebhookTarget('hooks.example.com', async () => [publicAddress]);

    expect(target).toEqual({
      hostname: 'hooks.example.com',
      address: '93.184.216.34',
      family: 4,
    });
  });

  it('rejects any private address in the resolution result', async () => {
    await expect(
      resolveWebhookTarget('hooks.example.com', async () => [
        publicAddress,
        { address: '10.0.0.1', family: 4 },
      ]),
    ).rejects.toThrow('private address');
  });

  it('rejects empty or failed resolution', async () => {
    await expect(resolveWebhookTarget('hooks.example.com', async () => [])).rejects.toThrow(
      'could not be resolved',
    );
    await expect(
      resolveWebhookTarget('hooks.example.com', async () => {
        throw new Error('dns down');
      }),
    ).rejects.toThrow('could not be resolved');
  });
});

describe('createPinnedLookup', () => {
  it('returns the prevalidated address instead of resolving again', async () => {
    const target: WebhookTarget = {
      hostname: 'hooks.example.com',
      address: '93.184.216.34',
      family: 4,
    };
    type LookupCallback = (
      error: NodeJS.ErrnoException | null,
      address: string | { address: string; family: number }[],
      family?: number,
    ) => void;
    const lookup = createPinnedLookup(target);
    const result = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      const callback: LookupCallback = (error, address, family): void => {
        if (error) {
          reject(error);
          return;
        }
        if (typeof address === 'string') {
          resolve({ address, family: family ?? 0 });
          return;
        }
        const selected = address[0];
        if (!selected) {
          reject(new Error('lookup returned no address'));
          return;
        }
        resolve(selected);
      };
      const invoke = lookup as unknown as (
        hostname: string,
        options: { family?: number; all?: boolean },
        callback: LookupCallback,
      ) => void;
      invoke('hooks.example.com', { all: true }, callback);
    });

    expect(result).toEqual({ address: '93.184.216.34', family: 4 });
  });

  it('supports the single-address lookup form', async () => {
    const target: WebhookTarget = {
      hostname: 'hooks.example.com',
      address: '93.184.216.34',
      family: 4,
    };
    type LookupCallback = (
      error: NodeJS.ErrnoException | null,
      address: string | { address: string; family: number }[],
      family?: number,
    ) => void;
    const lookup = createPinnedLookup(target);
    const result = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      const callback: LookupCallback = (error, address, family): void => {
        if (error) {
          reject(error);
          return;
        }
        if (typeof address === 'string') {
          resolve({ address, family: family ?? 0 });
          return;
        }
        reject(new Error('expected single-address lookup'));
      };
      const invoke = lookup as unknown as (
        hostname: string,
        options: { family?: number; all?: boolean },
        callback: LookupCallback,
      ) => void;
      invoke('hooks.example.com', { all: false }, callback);
    });

    expect(result).toEqual({ address: '93.184.216.34', family: 4 });
  });
});

describe('SafeWebhookHttpClient', () => {
  it('rejects private IP literals before opening a socket', async () => {
    const client = new SafeWebhookHttpClient({
      resolver: async () => {
        throw new Error('resolver should not run');
      },
    });

    await expect(client.request({ method: 'POST', url: 'https://127.0.0.1/hook' })).rejects.toThrow(
      'private address',
    );
  });

  it('rejects hostnames resolving to private addresses before opening a socket', async () => {
    const client = new SafeWebhookHttpClient({
      resolver: async () => [{ address: '10.0.0.1', family: 4 }],
    });

    await expect(
      client.request({ method: 'POST', url: 'https://hooks.example.com/hook' }),
    ).rejects.toThrow('private address');
  });
});
