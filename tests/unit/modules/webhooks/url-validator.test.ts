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
    ]) {
      await expect(validateWebhookUrl(url, { resolver })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
    }
  });

  it('rejects hostnames resolving to private addresses', async () => {
    await expect(
      validateWebhookUrl('https://hooks.example.com/otp', {
        resolver: async () => ['10.1.2.3'],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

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

  it('classifies private addresses', () => {
    expect(isPrivateAddress('10.0.0.1')).toBe(true);
    expect(isPrivateAddress('172.16.0.1')).toBe(true);
    expect(isPrivateAddress('192.168.0.1')).toBe(true);
    expect(isPrivateAddress('127.0.0.1')).toBe(true);
    expect(isPrivateAddress('169.254.169.254')).toBe(true);
    expect(isPrivateAddress('::1')).toBe(true);
    expect(isPrivateAddress('fd00::1')).toBe(true);
    expect(isPrivateAddress('93.184.216.34')).toBe(false);
    expect(isPrivateAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
    expect(isPrivateAddress('not-an-ip')).toBe(true);
  });
});
