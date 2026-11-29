import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedisRateLimiter } from '../../../src/infrastructure/rate-limit/redis.rate-limiter.js';
import { hasRedis, redisUrl, sleep, uniqueName } from '../helpers/services.js';

describe.skipIf(!hasRedis)('Redis rate limiter', () => {
  let redis: Redis;
  let secondClient: Redis;
  const keys: string[] = [];

  beforeAll(() => {
    redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    secondClient = new Redis(redisUrl, { maxRetriesPerRequest: null });
  });

  afterAll(async () => {
    if (keys.length > 0) {
      await redis?.del(...keys);
    }
    await Promise.all([redis?.quit(), secondClient?.quit()]);
  });

  function key(prefix: string): string {
    const value = uniqueName(prefix);
    keys.push(value);
    return value;
  }

  it('allows requests up to the limit and denies the next one', async () => {
    const limiter = new RedisRateLimiter(redis);
    const now = new Date();
    const limitKey = key('rl_limit');

    await expect(limiter.consume(limitKey, 2, 60, now)).resolves.toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 0,
    });
    await expect(limiter.consume(limitKey, 2, 60, now)).resolves.toEqual({
      allowed: true,
      remaining: 0,
      retryAfterSeconds: 0,
    });
    const denied = await limiter.consume(limitKey, 2, 60, now);
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
    expect(denied.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  it('keeps concurrent increments atomic', async () => {
    const limiter = new RedisRateLimiter(redis);
    const now = new Date();
    const limitKey = key('rl_concurrent');

    const decisions = await Promise.all(
      Array.from({ length: 20 }, () => limiter.consume(limitKey, 5, 60, now)),
    );

    expect(decisions.filter((decision) => decision.allowed)).toHaveLength(5);
    expect(decisions.filter((decision) => !decision.allowed)).toHaveLength(15);
  });

  it('shares counters between limiter instances', async () => {
    const first = new RedisRateLimiter(redis);
    const second = new RedisRateLimiter(secondClient);
    const now = new Date();
    const limitKey = key('rl_shared');

    await expect(first.consume(limitKey, 1, 60, now)).resolves.toMatchObject({ allowed: true });
    await expect(second.consume(limitKey, 1, 60, now)).resolves.toMatchObject({ allowed: false });
  });

  it('resets the counter after the window expires', async () => {
    const limiter = new RedisRateLimiter(redis);
    const now = new Date();
    const limitKey = key('rl_window');

    await expect(limiter.consume(limitKey, 1, 1, now)).resolves.toMatchObject({ allowed: true });
    await expect(limiter.consume(limitKey, 1, 1, now)).resolves.toMatchObject({ allowed: false });

    await sleep(1_100);

    await expect(limiter.consume(limitKey, 1, 1, now)).resolves.toMatchObject({ allowed: true });
  });
});
