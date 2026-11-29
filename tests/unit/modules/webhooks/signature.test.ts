import { describe, expect, it } from 'vitest';
import {
  signWebhook,
  verifyWebhookSignature,
  webhookSignature,
} from '../../../../src/modules/webhooks/signature.js';

describe('webhook signatures', () => {
  const secret = 'super-secret-signing-key';
  const body = '{"id":"event-1"}';
  const timestamp = 1_700_000_000;

  it('signs and verifies a payload', () => {
    const header = signWebhook(secret, timestamp, body);

    expect(header).toBe(`t=${timestamp},v1=${webhookSignature(secret, timestamp, body)}`);
    expect(verifyWebhookSignature(secret, header, body, { nowSeconds: timestamp })).toBe(true);
  });

  it('rejects a changed body, wrong secret or malformed header', () => {
    const header = signWebhook(secret, timestamp, body);

    expect(
      verifyWebhookSignature(secret, header, '{"id":"event-2"}', { nowSeconds: timestamp }),
    ).toBe(false);
    expect(verifyWebhookSignature('other-secret', header, body, { nowSeconds: timestamp })).toBe(
      false,
    );
    expect(verifyWebhookSignature(secret, 'v1=abc', body, { nowSeconds: timestamp })).toBe(false);
    expect(verifyWebhookSignature(secret, 't=abc,v1=def', body, { nowSeconds: timestamp })).toBe(
      false,
    );
  });

  it('rejects timestamps outside the tolerance window', () => {
    const header = signWebhook(secret, timestamp, body);

    expect(
      verifyWebhookSignature(secret, header, body, {
        nowSeconds: timestamp + 301,
        toleranceSeconds: 300,
      }),
    ).toBe(false);
  });
});
