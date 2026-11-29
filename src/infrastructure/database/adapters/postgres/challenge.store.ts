import { and, eq, gt, lte } from 'drizzle-orm';
import type { DatabaseHandle } from '../../connection.js';
import { withTenant } from '../../context.js';
import { otpChallenges } from '../../schema.js';
import type {
  ChallengeStore,
  CreateChallengeRecord,
  InvalidateActiveInput,
  ReplaceCodeRecord,
} from '../../interfaces/challenge-store.js';
import type { OtpChallenge } from '../../../../modules/otp/types.js';

type ChallengeRow = typeof otpChallenges.$inferSelect;

function mapChallenge(row: ChallengeRow): OtpChallenge {
  return {
    id: row.id,
    tenantId: row.tenantId,
    externalRef: row.externalRef,
    channel: row.channel,
    destination: row.destination,
    codeHash: row.codeHash,
    codeLength: row.codeLength,
    codeVersion: row.codeVersion,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    resendCount: row.resendCount,
    lastResentAt: row.lastResentAt,
    status: row.status,
    expiresAt: row.expiresAt,
    verifiedAt: row.verifiedAt,
    invalidatedAt: row.invalidatedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PostgresChallengeStore implements ChallengeStore {
  constructor(private readonly handle: DatabaseHandle) {}

  async create(input: CreateChallengeRecord): Promise<OtpChallenge> {
    return withTenant(this.handle, input.tenantId, async (db) => {
      const [row] = await db
        .insert(otpChallenges)
        .values({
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
        })
        .returning();

      if (!row) {
        throw new Error('Failed to create OTP challenge');
      }

      return mapChallenge(row);
    });
  }

  async findById(tenantId: string, challengeId: string): Promise<OtpChallenge | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .select()
        .from(otpChallenges)
        .where(and(eq(otpChallenges.tenantId, tenantId), eq(otpChallenges.id, challengeId)))
        .limit(1);

      return row ? mapChallenge(row) : null;
    });
  }

  async invalidateActive(
    tenantId: string,
    input: InvalidateActiveInput,
    at: Date,
  ): Promise<number> {
    if (!input.externalRef && !input.destination) {
      return 0;
    }

    return withTenant(this.handle, tenantId, async (db) => {
      const recipientCondition = input.externalRef
        ? eq(otpChallenges.externalRef, input.externalRef)
        : eq(otpChallenges.destination, input.destination ?? '');

      const rows = await db
        .update(otpChallenges)
        .set({ status: 'invalidated', invalidatedAt: at, updatedAt: at })
        .where(
          and(
            eq(otpChallenges.tenantId, tenantId),
            eq(otpChallenges.status, 'pending'),
            recipientCondition,
          ),
        )
        .returning({ id: otpChallenges.id });

      return rows.length;
    });
  }

  async incrementAttempts(
    tenantId: string,
    challengeId: string,
    at: Date,
  ): Promise<OtpChallenge | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      for (let retry = 0; retry < 3; retry += 1) {
        const [current] = await db
          .select()
          .from(otpChallenges)
          .where(and(eq(otpChallenges.tenantId, tenantId), eq(otpChallenges.id, challengeId)))
          .limit(1);

        if (!current || current.status !== 'pending') {
          return null;
        }

        const attempts = current.attempts + 1;
        const [row] = await db
          .update(otpChallenges)
          .set({
            attempts,
            status: attempts >= current.maxAttempts ? 'locked' : 'pending',
            updatedAt: at,
          })
          .where(
            and(
              eq(otpChallenges.tenantId, tenantId),
              eq(otpChallenges.id, challengeId),
              eq(otpChallenges.status, 'pending'),
              eq(otpChallenges.attempts, current.attempts),
            ),
          )
          .returning();

        if (row) {
          return mapChallenge(row);
        }
      }

      return null;
    });
  }

  async markVerified(tenantId: string, challengeId: string, at: Date): Promise<boolean> {
    return withTenant(this.handle, tenantId, async (db) => {
      const rows = await db
        .update(otpChallenges)
        .set({ status: 'verified', verifiedAt: at, updatedAt: at })
        .where(
          and(
            eq(otpChallenges.tenantId, tenantId),
            eq(otpChallenges.id, challengeId),
            eq(otpChallenges.status, 'pending'),
            gt(otpChallenges.expiresAt, at),
          ),
        )
        .returning({ id: otpChallenges.id });

      return rows.length > 0;
    });
  }

  async markExpired(tenantId: string, challengeId: string, at: Date): Promise<boolean> {
    return withTenant(this.handle, tenantId, async (db) => {
      const rows = await db
        .update(otpChallenges)
        .set({ status: 'expired', updatedAt: at })
        .where(
          and(
            eq(otpChallenges.tenantId, tenantId),
            eq(otpChallenges.id, challengeId),
            eq(otpChallenges.status, 'pending'),
            lte(otpChallenges.expiresAt, at),
          ),
        )
        .returning({ id: otpChallenges.id });

      return rows.length > 0;
    });
  }

  async markInvalidated(tenantId: string, challengeId: string, at: Date): Promise<boolean> {
    return withTenant(this.handle, tenantId, async (db) => {
      const rows = await db
        .update(otpChallenges)
        .set({ status: 'invalidated', invalidatedAt: at, updatedAt: at })
        .where(
          and(
            eq(otpChallenges.tenantId, tenantId),
            eq(otpChallenges.id, challengeId),
            eq(otpChallenges.status, 'pending'),
          ),
        )
        .returning({ id: otpChallenges.id });

      return rows.length > 0;
    });
  }

  async replaceCode(
    tenantId: string,
    challengeId: string,
    input: ReplaceCodeRecord,
  ): Promise<OtpChallenge | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      for (let retry = 0; retry < 3; retry += 1) {
        const [current] = await db
          .select()
          .from(otpChallenges)
          .where(and(eq(otpChallenges.tenantId, tenantId), eq(otpChallenges.id, challengeId)))
          .limit(1);

        if (!current || current.status !== 'pending') {
          return null;
        }

        const [row] = await db
          .update(otpChallenges)
          .set({
            codeHash: input.codeHash,
            expiresAt: input.expiresAt,
            codeVersion: current.codeVersion + 1,
            attempts: 0,
            resendCount: current.resendCount + 1,
            lastResentAt: input.now,
            status: 'pending',
            verifiedAt: null,
            invalidatedAt: null,
            updatedAt: input.now,
          })
          .where(
            and(
              eq(otpChallenges.tenantId, tenantId),
              eq(otpChallenges.id, challengeId),
              eq(otpChallenges.status, 'pending'),
              eq(otpChallenges.resendCount, current.resendCount),
            ),
          )
          .returning();

        if (row) {
          return mapChallenge(row);
        }
      }

      return null;
    });
  }
}
