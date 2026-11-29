import type { OtpChallenge } from '../../../../modules/otp/types.js';
import type {
  ChallengeStore,
  CreateChallengeRecord,
  InvalidateActiveInput,
  ReplaceCodeRecord,
} from '../../interfaces/challenge-store.js';

export class InMemoryChallengeStore implements ChallengeStore {
  private readonly challenges = new Map<string, OtpChallenge>();

  async create(input: CreateChallengeRecord): Promise<OtpChallenge> {
    const challenge: OtpChallenge = {
      id: input.id,
      tenantId: input.tenantId,
      externalRef: input.externalRef,
      channel: input.channel,
      destination: input.destination,
      codeHash: input.codeHash,
      codeLength: input.codeLength,
      codeVersion: 1,
      attempts: 0,
      maxAttempts: input.maxAttempts,
      resendCount: 0,
      lastResentAt: null,
      status: 'pending',
      expiresAt: input.expiresAt,
      verifiedAt: null,
      invalidatedAt: null,
      createdAt: input.now,
      updatedAt: input.now,
    };

    this.challenges.set(challenge.id, challenge);
    return { ...challenge };
  }

  async findById(tenantId: string, challengeId: string): Promise<OtpChallenge | null> {
    const challenge = this.challenges.get(challengeId);
    if (!challenge || challenge.tenantId !== tenantId) {
      return null;
    }
    return { ...challenge };
  }

  async invalidateActive(
    tenantId: string,
    input: InvalidateActiveInput,
    at: Date,
  ): Promise<number> {
    let count = 0;

    for (const [id, challenge] of this.challenges) {
      if (challenge.tenantId !== tenantId || challenge.status !== 'pending') {
        continue;
      }

      const matches = input.externalRef
        ? challenge.externalRef === input.externalRef
        : challenge.destination === input.destination;

      if (matches) {
        this.challenges.set(id, {
          ...challenge,
          status: 'invalidated',
          invalidatedAt: at,
          updatedAt: at,
        });
        count += 1;
      }
    }

    return count;
  }

  async incrementAttempts(
    tenantId: string,
    challengeId: string,
    at: Date,
  ): Promise<OtpChallenge | null> {
    const challenge = this.challenges.get(challengeId);
    if (!challenge || challenge.tenantId !== tenantId || challenge.status !== 'pending') {
      return null;
    }

    const attempts = challenge.attempts + 1;
    const updated: OtpChallenge = {
      ...challenge,
      attempts,
      status: attempts >= challenge.maxAttempts ? 'locked' : 'pending',
      updatedAt: at,
    };

    this.challenges.set(challengeId, updated);
    return { ...updated };
  }

  async markVerified(tenantId: string, challengeId: string, at: Date): Promise<boolean> {
    const challenge = this.challenges.get(challengeId);
    if (!challenge || challenge.tenantId !== tenantId || challenge.status !== 'pending') {
      return false;
    }

    this.challenges.set(challengeId, {
      ...challenge,
      status: 'verified',
      verifiedAt: at,
      updatedAt: at,
    });
    return true;
  }

  async markExpired(tenantId: string, challengeId: string, at: Date): Promise<boolean> {
    const challenge = this.challenges.get(challengeId);
    if (!challenge || challenge.tenantId !== tenantId || challenge.status !== 'pending') {
      return false;
    }

    this.challenges.set(challengeId, {
      ...challenge,
      status: 'expired',
      updatedAt: at,
    });
    return true;
  }

  async markInvalidated(tenantId: string, challengeId: string, at: Date): Promise<boolean> {
    const challenge = this.challenges.get(challengeId);
    if (!challenge || challenge.tenantId !== tenantId || challenge.status !== 'pending') {
      return false;
    }

    this.challenges.set(challengeId, {
      ...challenge,
      status: 'invalidated',
      invalidatedAt: at,
      updatedAt: at,
    });
    return true;
  }

  async replaceCode(
    tenantId: string,
    challengeId: string,
    input: ReplaceCodeRecord,
  ): Promise<OtpChallenge | null> {
    const challenge = this.challenges.get(challengeId);
    if (!challenge || challenge.tenantId !== tenantId || challenge.status !== 'pending') {
      return null;
    }

    const updated: OtpChallenge = {
      ...challenge,
      codeHash: input.codeHash,
      expiresAt: input.expiresAt,
      codeVersion: challenge.codeVersion + 1,
      attempts: 0,
      resendCount: challenge.resendCount + 1,
      lastResentAt: input.now,
      status: 'pending',
      verifiedAt: null,
      invalidatedAt: null,
      updatedAt: input.now,
    };

    this.challenges.set(challengeId, updated);
    return { ...updated };
  }
}
