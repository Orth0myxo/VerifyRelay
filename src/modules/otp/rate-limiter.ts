import { createHash } from 'node:crypto';

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(key: string, limit: number, windowSeconds: number, now: Date): Promise<RateLimitDecision>;
}

export interface RateLimitRule {
  limit: number;
  windowSeconds: number;
}

export interface OtpRateLimitPolicy {
  requestPerDestination: RateLimitRule;
  requestPerTenant: RateLimitRule;
  resendPerChallenge: RateLimitRule;
}

export const DEFAULT_OTP_RATE_LIMITS: OtpRateLimitPolicy = {
  requestPerDestination: { limit: 5, windowSeconds: 300 },
  requestPerTenant: { limit: 60, windowSeconds: 300 },
  resendPerChallenge: { limit: 5, windowSeconds: 300 },
};

export function rateLimitKey(kind: string, tenantId: string, identifier: string): string {
  const digest = createHash('sha256').update(identifier, 'utf8').digest('hex').slice(0, 32);
  return `otp:rl:${kind}:${tenantId}:${digest}`;
}

interface Bucket {
  count: number;
  resetAtMs: number;
}

export class InMemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
    now: Date,
  ): Promise<RateLimitDecision> {
    const nowMs = now.getTime();
    let bucket = this.buckets.get(key);

    if (!bucket || bucket.resetAtMs <= nowMs) {
      bucket = { count: 0, resetAtMs: nowMs + windowSeconds * 1000 };
    }

    bucket.count += 1;
    this.buckets.set(key, bucket);

    const allowed = bucket.count <= limit;
    const remaining = Math.max(0, limit - bucket.count);
    const retryAfterSeconds = allowed
      ? 0
      : Math.max(1, Math.ceil((bucket.resetAtMs - nowMs) / 1000));

    return { allowed, remaining, retryAfterSeconds };
  }
}
