import { describe, expect, it } from 'vitest';
import { InMemoryChallengeStore } from '../../../../src/infrastructure/database/adapters/in-memory/challenge.store.js';
import { OtpService } from '../../../../src/modules/otp/otp.service.js';
import {
  DEFAULT_OTP_RATE_LIMITS,
  InMemoryRateLimiter,
  rateLimitKey,
} from '../../../../src/modules/otp/rate-limiter.js';
import type { OtpRateLimitPolicy } from '../../../../src/modules/otp/rate-limiter.js';
import type { OtpPolicy, RequestOtpInput } from '../../../../src/modules/otp/types.js';

const START = new Date('2026-01-01T00:00:00.000Z');
const PEPPER = 'test-pepper-at-least-16-chars';

const POLICY: OtpPolicy = {
  otpLength: 6,
  ttlSeconds: 300,
  maxAttempts: 3,
  resendCooldownSeconds: 60,
  maxResends: 2,
};

const HIGH_LIMITS: OtpRateLimitPolicy = {
  requestPerDestination: { limit: 1000, windowSeconds: 300 },
  requestPerTenant: { limit: 1000, windowSeconds: 300 },
  resendPerChallenge: { limit: 1000, windowSeconds: 300 },
};

function build(options: { rateLimits?: OtpRateLimitPolicy } = {}) {
  let now = new Date(START);
  let codeSeq = 0;
  let idSeq = 0;

  const store = new InMemoryChallengeStore();
  const service = new OtpService({
    challenges: store,
    rateLimiter: new InMemoryRateLimiter(),
    pepper: PEPPER,
    now: () => now,
    newChallengeId: () => `ch_test_${++idSeq}`,
    newCode: (length) => String(++codeSeq).padStart(length, '0').slice(-length),
    rateLimits: options.rateLimits ?? HIGH_LIMITS,
  });

  return {
    service,
    store,
    now: () => now,
    advance: (seconds: number) => {
      now = new Date(now.getTime() + seconds * 1000);
    },
  };
}

function request(service: OtpService, overrides: Partial<RequestOtpInput> = {}) {
  return service.requestOtp({
    tenantId: 'tenant-a',
    channel: 'sms',
    destination: '+15551234567',
    externalRef: 'user-1',
    policy: POLICY,
    ...overrides,
  });
}

describe('OtpService.requestOtp', () => {
  it('returns the plaintext code but stores only a keyed hash', async () => {
    const { service, store } = build();

    const result = await request(service);

    expect(result.code).toMatch(/^\d{6}$/);
    expect(result.challenge.status).toBe('pending');
    expect(result.challenge.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.challenge.codeHash).not.toBe(result.code);

    const stored = await store.findById('tenant-a', result.challenge.id);
    expect(stored).not.toBeNull();
    expect(stored).not.toHaveProperty('code');
    expect(stored?.codeHash).toBe(result.challenge.codeHash);
    expect(stored?.destination).toBe('+15551234567');
  });

  it('applies the supplied policy to expiry, length and attempt limits', async () => {
    const { service } = build();

    const result = await request(service);

    expect(result.challenge.expiresAt.getTime()).toBe(START.getTime() + 300_000);
    expect(result.challenge.maxAttempts).toBe(3);
    expect(result.challenge.codeLength).toBe(6);
    expect(result.challenge.codeVersion).toBe(1);
    expect(result.challenge.resendCount).toBe(0);
    expect(result.challenge.lastResentAt).toBeNull();
  });

  it('invalidates a previous pending challenge for the same external reference', async () => {
    const { service, store } = build();

    const first = await request(service, { destination: '+15550000001' });
    const second = await request(service, { destination: '+15550000002' });

    const storedFirst = await store.findById('tenant-a', first.challenge.id);
    expect(storedFirst?.status).toBe('invalidated');
    expect(storedFirst?.invalidatedAt).not.toBeNull();
    expect(second.challenge.status).toBe('pending');

    const verified = await service.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: first.challenge.id,
      code: first.code,
    });
    expect(verified.status).toBe('invalidated');
  });

  it('invalidates a previous pending challenge for the same destination without externalRef', async () => {
    const { service, store } = build();

    const first = await request(service, { externalRef: null });
    const second = await request(service, { externalRef: null });

    expect((await store.findById('tenant-a', first.challenge.id))?.status).toBe('invalidated');
    expect(second.challenge.status).toBe('pending');
  });

  it("never invalidates another tenant's challenge for the same reference", async () => {
    const { service, store } = build();

    const first = await request(service, { tenantId: 'tenant-a' });
    const second = await request(service, { tenantId: 'tenant-b' });

    expect((await store.findById('tenant-a', first.challenge.id))?.status).toBe('pending');
    expect((await store.findById('tenant-b', second.challenge.id))?.status).toBe('pending');
  });

  it('rejects invalid input', async () => {
    const { service } = build();

    await expect(request(service, { policy: { ...POLICY, otpLength: 3 } })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(request(service, { channel: 'email' as never })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(request(service, { destination: '   ' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('refuses to start with a weak pepper', () => {
    const store = new InMemoryChallengeStore();

    expect(
      () =>
        new OtpService({
          challenges: store,
          rateLimiter: new InMemoryRateLimiter(),
          pepper: 'too-short',
        }),
    ).toThrow(/pepper/i);
  });
});

describe('OtpService.getChallengeStatus', () => {
  it('marks and reports an expired pending challenge', async () => {
    const { service, store, advance } = build();
    const created = await request(service);

    advance(301);
    const status = await service.getChallengeStatus('tenant-a', created.challenge.id);

    expect(status?.status).toBe('expired');
    expect((await store.findById('tenant-a', created.challenge.id))?.status).toBe('expired');
  });

  it('leaves live and terminal challenges unchanged', async () => {
    const { service, advance } = build();
    const created = await request(service);
    const live = await service.getChallengeStatus('tenant-a', created.challenge.id);
    expect(live?.status).toBe('pending');

    await service.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      code: created.code,
    });
    advance(301);
    const verified = await service.getChallengeStatus('tenant-a', created.challenge.id);
    expect(verified?.status).toBe('verified');
    await expect(service.getChallengeStatus('tenant-b', created.challenge.id)).resolves.toBeNull();
  });
});

describe('OtpService.verifyOtp', () => {
  it('verifies the correct code and refuses to reuse it', async () => {
    const { service } = build();

    const created = await request(service);
    const verified = await service.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      code: created.code,
    });

    expect(verified.status).toBe('verified');
    if (verified.status !== 'verified') {
      throw new Error('expected verified');
    }
    expect(verified.challenge.status).toBe('verified');
    expect(verified.challenge.verifiedAt).toEqual(START);

    const again = await service.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      code: created.code,
    });
    expect(again.status).toBe('already_verified');
  });

  it('counts wrong attempts and locks the challenge at the limit', async () => {
    const { service, store } = build();
    const created = await request(service);

    const first = await service.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      code: '999999',
    });
    expect(first).toEqual({ status: 'invalid', attemptsRemaining: 2 });

    const second = await service.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      code: '999999',
    });
    expect(second).toEqual({ status: 'invalid', attemptsRemaining: 1 });

    const third = await service.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      code: '999999',
    });
    expect(third).toEqual({ status: 'locked', attemptsRemaining: 0 });
    expect((await store.findById('tenant-a', created.challenge.id))?.status).toBe('locked');

    const correctAfterLock = await service.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      code: created.code,
    });
    expect(correctAfterLock.status).toBe('locked');
  });

  it('reports expired challenges and marks them expired', async () => {
    const { service, store, advance } = build();
    const created = await request(service);

    advance(301);

    const result = await service.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      code: created.code,
    });

    expect(result.status).toBe('expired');
    expect((await store.findById('tenant-a', created.challenge.id))?.status).toBe('expired');
  });

  it('never reveals challenges across tenants', async () => {
    const { service } = build();
    const created = await request(service);

    const result = await service.verifyOtp({
      tenantId: 'tenant-b',
      challengeId: created.challenge.id,
      code: created.code,
    });

    expect(result.status).toBe('not_found');
  });

  it('rejects malformed codes without touching the challenge', async () => {
    const { service, store } = build();
    const created = await request(service);

    await expect(
      service.verifyOtp({
        tenantId: 'tenant-a',
        challengeId: created.challenge.id,
        code: 'abc',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    expect((await store.findById('tenant-a', created.challenge.id))?.attempts).toBe(0);
  });
});

describe('OtpService.resendOtp', () => {
  it('enforces the cooldown and then rotates the code in place', async () => {
    const { service, store, advance } = build();
    const created = await request(service);

    advance(10);

    await expect(
      service.resendOtp({
        tenantId: 'tenant-a',
        challengeId: created.challenge.id,
        policy: POLICY,
      }),
    ).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      statusCode: 429,
      details: { retryAfterSeconds: 50 },
    });

    advance(51);

    const resent = await service.resendOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      policy: POLICY,
    });

    expect(resent.challenge.id).toBe(created.challenge.id);
    expect(resent.code).not.toBe(created.code);
    expect(resent.challenge.codeVersion).toBe(created.challenge.codeVersion + 1);
    expect(resent.challenge.resendCount).toBe(1);
    expect(resent.challenge.attempts).toBe(0);
    expect(resent.challenge.lastResentAt).not.toBeNull();
    expect(resent.challenge.expiresAt.getTime()).toBeGreaterThan(
      created.challenge.expiresAt.getTime(),
    );

    const oldCode = await service.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      code: created.code,
    });
    expect(oldCode.status).toBe('invalid');

    const newCode = await service.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      code: resent.code,
    });
    expect(newCode.status).toBe('verified');
    expect((await store.findById('tenant-a', created.challenge.id))?.status).toBe('verified');
  });

  it('stops after the configured maximum number of resends', async () => {
    const { service, advance } = build();
    const created = await request(service);

    advance(61);
    await service.resendOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      policy: POLICY,
    });

    advance(61);
    await service.resendOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      policy: POLICY,
    });

    advance(61);
    await expect(
      service.resendOtp({
        tenantId: 'tenant-a',
        challengeId: created.challenge.id,
        policy: POLICY,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('refuses to resend verified, invalidated or unknown challenges', async () => {
    const { service } = build();
    const created = await request(service);

    await service.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      code: created.code,
    });

    await expect(
      service.resendOtp({
        tenantId: 'tenant-a',
        challengeId: created.challenge.id,
        policy: POLICY,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    await expect(
      service.resendOtp({ tenantId: 'tenant-a', challengeId: 'missing', policy: POLICY }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('never resends across tenants', async () => {
    const { service } = build();
    const created = await request(service);

    await expect(
      service.resendOtp({
        tenantId: 'tenant-b',
        challengeId: created.challenge.id,
        policy: POLICY,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('OtpService rate limiting', () => {
  it('limits requests per destination', async () => {
    const { service } = build({
      rateLimits: {
        ...HIGH_LIMITS,
        requestPerDestination: { limit: 1, windowSeconds: 300 },
      },
    });

    await request(service, { destination: '+15550000001' });
    await expect(request(service, { destination: '+15550000001' })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      statusCode: 429,
    });

    await expect(request(service, { destination: '+15550000002' })).resolves.toBeDefined();
  });

  it('limits requests per tenant across destinations', async () => {
    const { service } = build({
      rateLimits: {
        ...HIGH_LIMITS,
        requestPerTenant: { limit: 1, windowSeconds: 300 },
      },
    });

    await request(service, { destination: '+15550000001' });
    await expect(request(service, { destination: '+15550000002' })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
  });

  it('limits resends per challenge', async () => {
    const { service, advance } = build({
      rateLimits: {
        ...HIGH_LIMITS,
        resendPerChallenge: { limit: 1, windowSeconds: 300 },
      },
    });
    const created = await request(service);

    advance(61);
    await service.resendOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      policy: { ...POLICY, maxResends: 10 },
    });

    advance(61);
    await expect(
      service.resendOtp({
        tenantId: 'tenant-a',
        challengeId: created.challenge.id,
        policy: { ...POLICY, maxResends: 10 },
      }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });
});

describe('rateLimitKey', () => {
  it('hashes identifiers instead of embedding them', () => {
    const key = rateLimitKey('request-destination', 'tenant-a', '+15551234567');

    expect(key).not.toContain('+15551234567');
    expect(key).toContain('tenant-a');
    expect(rateLimitKey('request-destination', 'tenant-a', '+15551234567')).toBe(key);
    expect(rateLimitKey('request-destination', 'tenant-b', '+15551234567')).not.toBe(key);
  });
});

describe('InMemoryRateLimiter', () => {
  it('resets the bucket when the window elapses', async () => {
    const limiter = new InMemoryRateLimiter();
    const now = new Date(START);

    const first = await limiter.consume('key', 1, 60, now);
    expect(first).toEqual({ allowed: true, remaining: 0, retryAfterSeconds: 0 });

    const denied = await limiter.consume('key', 1, 60, new Date(now.getTime() + 1000));
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
    expect(denied.retryAfterSeconds).toBe(59);

    const reset = await limiter.consume('key', 1, 60, new Date(now.getTime() + 60_000));
    expect(reset.allowed).toBe(true);
  });

  it('exposes the documented default rules', () => {
    expect(DEFAULT_OTP_RATE_LIMITS.requestPerDestination.limit).toBeGreaterThan(0);
    expect(DEFAULT_OTP_RATE_LIMITS.requestPerTenant.limit).toBeGreaterThan(0);
    expect(DEFAULT_OTP_RATE_LIMITS.resendPerChallenge.limit).toBeGreaterThan(0);
  });
});
