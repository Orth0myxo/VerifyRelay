import { describe, expect, it } from 'vitest';
import {
  isPrivateAddress,
  validateWebhookUrl,
} from '../../../../src/modules/webhooks/url-validator.js';

const resolver = async () => ['93.184.216.34'];

describe('validateWebhookUrl', () => {
  it('accepts a public HTTPS URL', async () => {
    const url = await validateWebhookUrl('https://hooks.example.com/otp', { resolver });
    expect(url.toString()).toBe('https://hooks.example.com/otp');
  });

  it('rejects HTTP unless insecure mode is explicit', async () => {
    await expect(
      validateWebhookUrl('http://hooks.example.com/otp', { resolver }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      validateWebhookUrl('http://hooks.example.com/otp', { resolver, allowInsecure: true }),
    ).resolves.toBeInstanceOf(URL);
  });

  it('rejects credentials and non-default ports', async () => {
    await expect(
      validateWebhookUrl('https://user:pass@hooks.example.com/otp', { resolver }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      validateWebhookUrl('https://hooks.example.com:8443/otp', { resolver }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('rejects local names, private literals and metadata addresses', async () => {
    for (const url of [
      'https://localhost/hook',
      'https://service.local/hook',
      'https://metadata.google.internal/hook',
      'https://127.0.0.1/hook',
      'https://10.0.0.1/hook',
      'https://192.168.1.10/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://[64:ff9b::7f00:1]/hook',
      'https://[2002:7f00:1::]/hook',
    ]) {
      await expect(validateWebhookUrl(url, { resolver })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
    }
  });

  it('rejects hostnames resolving to private addresses', async () => {
    for (const privateAddress of ['10.1.2.3', '::ffff:127.0.0.1', '64:ff9b::7f00:1']) {
      await expect(
        validateWebhookUrl('https://hooks.example.com/otp', {
          resolver: async () => [privateAddress],
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    }

    await expect(
      validateWebhookUrl('https://hooks.example.com/otp', {
        resolver: async () => [],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      validateWebhookUrl('https://hooks.example.com/otp', {
        resolver: async () => {
          throw new Error('dns down');
        },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('enforces an optional host allowlist', async () => {
    await expect(
      validateWebhookUrl('https://hooks.example.com/otp', {
        resolver,
        allowedHosts: ['example.com'],
      }),
    ).resolves.toBeInstanceOf(URL);

    await expect(
      validateWebhookUrl('https://evil.test/otp', {
        resolver,
        allowedHosts: ['example.com'],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('classifies private, reserved and transition addresses', () => {
    for (const address of [
      '10.0.0.1',
      '172.16.0.1',
      '192.168.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '240.0.0.1',
      '::1',
      'fd00::1',
      'fe80::1%eth0',
      'fec0::1',
      '100::1',
      '2001::1',
      '2001:db8::1',
      '3fff::1',
      '::ffff:127.0.0.1',
      '::7f00:1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::',
    ]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }

    expect(isPrivateAddress('93.184.216.34')).toBe(false);
    expect(isPrivateAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
    expect(isPrivateAddress('::ffff:8.8.8.8')).toBe(false);
    expect(isPrivateAddress('not-an-ip')).toBe(true);
  });
});
