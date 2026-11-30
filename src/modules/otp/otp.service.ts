import type { ChallengeStore } from '../../infrastructure/database/interfaces/challenge-store.js';
import { badRequest, conflict, notFound, rateLimited } from '../../shared/errors/index.js';
import { generateChallengeId } from './challenge-id.js';
import { generateOtp } from './generate.js';
import { assertPepper, computeOtpHash, verifyOtpHash } from './hashing.js';
import { requestOtpSchema, resendOtpSchema, verifyOtpSchema } from './otp.schemas.js';
import { DEFAULT_OTP_RATE_LIMITS, rateLimitKey } from './rate-limiter.js';
import type { OtpRateLimitPolicy, RateLimitRule, RateLimiter } from './rate-limiter.js';
import type {
  OtpChallenge,
  RequestOtpInput,
  RequestOtpResult,
  ResendOtpInput,
  VerifyOtpInput,
  VerifyOtpResult,
} from './types.js';

export interface OtpServiceDependencies {
  challenges: ChallengeStore;
  rateLimiter: RateLimiter;
  pepper: string;
  now?: () => Date;
  newChallengeId?: () => string;
  newCode?: (length: number) => string;
  rateLimits?: OtpRateLimitPolicy;
}

export class OtpService {
  private readonly deps: OtpServiceDependencies;
  private readonly now: () => Date;
  private readonly newChallengeId: () => string;
  private readonly newCode: (length: number) => string;
  private readonly rateLimits: OtpRateLimitPolicy;

  constructor(deps: OtpServiceDependencies) {
    assertPepper(deps.pepper);
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
    this.newChallengeId = deps.newChallengeId ?? generateChallengeId;
    this.newCode = deps.newCode ?? generateOtp;
    this.rateLimits = deps.rateLimits ?? DEFAULT_OTP_RATE_LIMITS;
  }

  async requestOtp(input: RequestOtpInput): Promise<RequestOtpResult> {
    const parsed = requestOtpSchema.safeParse(input);
    if (!parsed.success) {
      throw badRequest('Invalid OTP request', parsed.error.flatten());
    }

    const data = parsed.data;
    const now = this.now();

    await this.enforceLimit(
      rateLimitKey('request-destination', data.tenantId, data.destination),
      this.rateLimits.requestPerDestination,
      now,
    );
    await this.enforceLimit(
      rateLimitKey('request-tenant', data.tenantId, data.tenantId),
      this.rateLimits.requestPerTenant,
      now,
    );

    await this.deps.challenges.invalidateActive(
      data.tenantId,
      { externalRef: data.externalRef ?? null, destination: data.destination },
      now,
    );

    const challengeId = this.newChallengeId();
    const code = this.newCode(data.policy.otpLength);
    const codeHash = computeOtpHash(this.deps.pepper, challengeId, code);
    const expiresAt = new Date(now.getTime() + data.policy.ttlSeconds * 1000);

    const challenge = await this.deps.challenges.create({
      id: challengeId,
      tenantId: data.tenantId,
      externalRef: data.externalRef ?? null,
      channel: data.channel,
      destination: data.destination,
      codeHash,
      codeLength: data.policy.otpLength,
      maxAttempts: data.policy.maxAttempts,
      expiresAt,
      now,
    });

    return { challenge, code };
  }

  async resendOtp(input: ResendOtpInput): Promise<RequestOtpResult> {
    const parsed = resendOtpSchema.safeParse(input);
    if (!parsed.success) {
      throw badRequest('Invalid OTP resend request', parsed.error.flatten());
    }

    const data = parsed.data;
    const now = this.now();
    const challenge = await this.deps.challenges.findById(data.tenantId, data.challengeId);

    if (!challenge) {
      throw notFound('Challenge not found');
    }

    if (challenge.status !== 'pending') {
      throw conflict('Challenge is not pending');
    }

    const lastSentAt = challenge.lastResentAt ?? challenge.createdAt;
    const cooldownMs = data.policy.resendCooldownSeconds * 1000;
    const elapsedMs = now.getTime() - lastSentAt.getTime();

    if (elapsedMs < cooldownMs) {
      throw rateLimited('Resend cooldown active', {
        retryAfterSeconds: Math.ceil((cooldownMs - elapsedMs) / 1000),
      });
    }

    if (challenge.resendCount >= data.policy.maxResends) {
      throw conflict('Resend limit reached');
    }

    await this.enforceLimit(
      rateLimitKey('resend-challenge', data.tenantId, data.challengeId),
      this.rateLimits.resendPerChallenge,
      now,
    );

    const code = this.newCode(challenge.codeLength);
    const codeHash = computeOtpHash(this.deps.pepper, challenge.id, code);
    const expiresAt = new Date(now.getTime() + data.policy.ttlSeconds * 1000);

    const updated = await this.deps.challenges.replaceCode(data.tenantId, data.challengeId, {
      codeHash,
      expiresAt,
      now,
    });

    if (!updated) {
      throw conflict('Challenge cannot be resent');
    }

    return { challenge: updated, code };
  }

  async findChallenge(tenantId: string, challengeId: string): Promise<OtpChallenge | null> {
    return this.deps.challenges.findById(tenantId, challengeId);
  }

  async getChallengeStatus(tenantId: string, challengeId: string): Promise<OtpChallenge | null> {
    const challenge = await this.deps.challenges.findById(tenantId, challengeId);
    if (!challenge) {
      return null;
    }

    const now = this.now();
    if (challenge.status === 'pending' && challenge.expiresAt.getTime() <= now.getTime()) {
      await this.deps.challenges.markExpired(tenantId, challengeId, now);
      return { ...challenge, status: 'expired', updatedAt: now };
    }

    return challenge;
  }

  async verifyOtp(input: VerifyOtpInput): Promise<VerifyOtpResult> {
    const parsed = verifyOtpSchema.safeParse(input);
    if (!parsed.success) {
      throw badRequest('Invalid OTP verification request', parsed.error.flatten());
    }

    const data = parsed.data;
    const now = this.now();
    const challenge = await this.deps.challenges.findById(data.tenantId, data.challengeId);

    if (!challenge) {
      return { status: 'not_found' };
    }

    if (challenge.status === 'verified') {
      return { status: 'already_verified' };
    }
    if (challenge.status === 'invalidated') {
      return { status: 'invalidated' };
    }
    if (challenge.status === 'locked') {
      return { status: 'locked', attemptsRemaining: 0 };
    }

    if (challenge.status === 'expired' || challenge.expiresAt.getTime() <= now.getTime()) {
      if (challenge.status === 'pending') {
        await this.deps.challenges.markExpired(data.tenantId, data.challengeId, now);
      }
      return { status: 'expired' };
    }

    if (!verifyOtpHash(this.deps.pepper, challenge.id, data.code, challenge.codeHash)) {
      const updated = await this.deps.challenges.incrementAttempts(
        data.tenantId,
        data.challengeId,
        now,
      );

      if (!updated) {
        const latest = await this.deps.challenges.findById(data.tenantId, data.challengeId);
        if (!latest) {
          return { status: 'not_found' };
        }
        if (latest.status === 'locked') {
          return { status: 'locked', attemptsRemaining: 0 };
        }
        if (latest.status === 'expired') {
          return { status: 'expired' };
        }
        if (latest.status === 'invalidated') {
          return { status: 'invalidated' };
        }
        if (latest.status === 'verified') {
          return { status: 'already_verified' };
        }
        return {
          status: 'invalid',
          attemptsRemaining: Math.max(0, latest.maxAttempts - latest.attempts),
        };
      }
      if (updated.status === 'locked') {
        return { status: 'locked', attemptsRemaining: 0 };
      }

      return {
        status: 'invalid',
        attemptsRemaining: Math.max(0, updated.maxAttempts - updated.attempts),
      };
    }

    const verified = await this.deps.challenges.markVerified(data.tenantId, data.challengeId, now);

    if (!verified) {
      const latest = await this.deps.challenges.findById(data.tenantId, data.challengeId);
      if (!latest) {
        return { status: 'not_found' };
      }
      if (latest.status === 'expired') {
        return { status: 'expired' };
      }
      if (latest.status === 'invalidated') {
        return { status: 'invalidated' };
      }
      if (latest.status === 'locked') {
        return { status: 'locked', attemptsRemaining: 0 };
      }
      return { status: 'already_verified' };
    }

    const verifiedChallenge: OtpChallenge = {
      ...challenge,
      status: 'verified',
      verifiedAt: now,
      updatedAt: now,
    };

    return { status: 'verified', challenge: verifiedChallenge };
  }

  private async enforceLimit(key: string, rule: RateLimitRule, now: Date): Promise<void> {
    const decision = await this.deps.rateLimiter.consume(key, rule.limit, rule.windowSeconds, now);

    if (!decision.allowed) {
      throw rateLimited('Too many OTP requests', {
        retryAfterSeconds: decision.retryAfterSeconds,
        limit: rule.limit,
        windowSeconds: rule.windowSeconds,
      });
    }
  }
}
