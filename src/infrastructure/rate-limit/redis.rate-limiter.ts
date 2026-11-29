import type { RateLimitDecision, RateLimiter } from '../../modules/otp/rate-limiter.js';

const CONSUME_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`;

export interface RedisEvalClient {
  eval(script: string, numberOfKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

export class RedisRateLimiter implements RateLimiter {
  constructor(private readonly redis: RedisEvalClient) {}

  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
    _now: Date,
  ): Promise<RateLimitDecision> {
    const windowMs = Math.max(1, Math.round(windowSeconds * 1000));
    const raw = await this.redis.eval(CONSUME_SCRIPT, 1, key, windowMs);
    const values = Array.isArray(raw) ? raw : [];
    const count = Number(values[0]);
    const ttl = Number(values[1]);

    if (!Number.isFinite(count) || !Number.isFinite(ttl)) {
      throw new Error('Unexpected Redis rate limiter response');
    }

    const allowed = count <= limit;
    const remaining = Math.max(0, limit - count);
    const retryAfterSeconds = allowed
      ? 0
      : Math.max(1, Math.ceil((ttl >= 0 ? ttl : windowMs) / 1000));

    return { allowed, remaining, retryAfterSeconds };
  }
}
