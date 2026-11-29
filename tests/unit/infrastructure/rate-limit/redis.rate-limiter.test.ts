import { describe, expect, it } from 'vitest';
import { RedisRateLimiter } from '../../../../src/infrastructure/rate-limit/redis.rate-limiter.js';
import type { RedisEvalClient } from '../../../../src/infrastructure/rate-limit/redis.rate-limiter.js';

const NOW = new Date('2026-01-01T00:00:00.000Z');

class FakeRedis implements RedisEvalClient {
  readonly calls: Array<{ script: string; numberOfKeys: number; args: (string | number)[] }> = [];
  private readonly responses: unknown[];

  constructor(...responses: unknown[]) {
    this.responses = responses;
  }

  async eval(script: string, numberOfKeys: number, ...args: (string | number)[]): Promise<unknown> {
    this.calls.push({ script, numberOfKeys, args });
    return this.responses.shift();
  }
}

describe('RedisRateLimiter', () => {
  it('allows requests under the limit', async () => {
    const redis = new FakeRedis([1, 60_000]);
    const limiter = new RedisRateLimiter(redis);

    const decision = await limiter.consume('otp:rl:key', 2, 300, NOW);

    expect(decision).toEqual({ allowed: true, remaining: 1, retryAfterSeconds: 0 });
    expect(redis.calls[0]).toMatchObject({
      numberOfKeys: 1,
      args: ['otp:rl:key', 300_000],
    });
    expect(redis.calls[0]?.script).toContain('INCR');
    expect(redis.calls[0]?.script).toContain('PEXPIRE');
  });

  it('denies requests over the limit and reports the remaining TTL', async () => {
    const limiter = new RedisRateLimiter(new FakeRedis([3, 50_500]));

    const decision = await limiter.consume('key', 2, 300, NOW);

    expect(decision).toEqual({ allowed: false, remaining: 0, retryAfterSeconds: 51 });
  });

  it('falls back to the window when Redis reports no TTL', async () => {
    const limiter = new RedisRateLimiter(new FakeRedis([2, -1]));

    const decision = await limiter.consume('key', 1, 60, NOW);

    expect(decision).toEqual({ allowed: false, remaining: 0, retryAfterSeconds: 60 });
  });

  it('rejects unexpected Redis responses', async () => {
    const limiter = new RedisRateLimiter(new FakeRedis(null));

    await expect(limiter.consume('key', 1, 60, NOW)).rejects.toThrow(/unexpected/i);
  });
});
