import { createHmac, timingSafeEqual } from 'node:crypto';

export function computeWebhookSignature(secret: string, rawBody: string): string {
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

export function verifyWebhookSignature(
  secret: string,
  rawBody: string,
  provided: string | undefined,
): boolean {
  if (!provided) {
    return false;
  }

  const normalized = provided.startsWith('sha256=') ? provided.slice(7) : provided;
  const expected = Buffer.from(computeWebhookSignature(secret, rawBody), 'hex');

  let actual: Buffer;
  try {
    actual = Buffer.from(normalized, /^[0-9a-fA-F]+$/.test(normalized) ? 'hex' : 'base64');
  } catch {
    return false;
  }

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}
