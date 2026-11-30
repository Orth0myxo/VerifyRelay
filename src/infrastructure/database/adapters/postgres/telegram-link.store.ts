import { and, eq, gt, isNull } from 'drizzle-orm';
import type { DatabaseHandle } from '../../connection.js';
import { withTenant } from '../../context.js';
import { telegramLinkTokens, telegramLinks } from '../../schema.js';
import type {
  ConsumeTelegramLinkTokenInput,
  CreateTelegramLinkTokenInput,
  TelegramLink,
  TelegramLinkToken,
} from '../../../../modules/telegram/types.js';
import type { TelegramLinkStore } from '../../interfaces/telegram-link-store.js';

type LinkRow = typeof telegramLinks.$inferSelect;
type TokenRow = typeof telegramLinkTokens.$inferSelect;

function mapLink(row: LinkRow): TelegramLink {
  return {
    id: row.id,
    tenantId: row.tenantId,
    externalRef: row.externalRef,
    chatId: row.chatId,
    status: row.status,
    linkedAt: row.linkedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapToken(row: TokenRow): TelegramLinkToken {
  return {
    id: row.id,
    tenantId: row.tenantId,
    externalRef: row.externalRef,
    tokenHash: row.tokenHash,
    expiresAt: row.expiresAt,
    usedAt: row.usedAt,
    createdAt: row.createdAt,
  };
}

export class PostgresTelegramLinkStore implements TelegramLinkStore {
  constructor(private readonly handle: DatabaseHandle) {}

  async createLinkToken(input: CreateTelegramLinkTokenInput): Promise<TelegramLinkToken> {
    return withTenant(this.handle, input.tenantId, async (db) => {
      const [row] = await db
        .insert(telegramLinkTokens)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          externalRef: input.externalRef,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
          usedAt: null,
          createdAt: input.now,
        })
        .returning();

      if (!row) {
        throw new Error('Failed to create Telegram link token');
      }
      return mapToken(row);
    });
  }

  async consumeLinkToken(input: ConsumeTelegramLinkTokenInput): Promise<TelegramLink | null> {
    return withTenant(this.handle, input.tenantId, async (db) => {
      const [token] = await db
        .select()
        .from(telegramLinkTokens)
        .where(
          and(
            eq(telegramLinkTokens.tenantId, input.tenantId),
            eq(telegramLinkTokens.tokenHash, input.tokenHash),
            isNull(telegramLinkTokens.usedAt),
            gt(telegramLinkTokens.expiresAt, input.at),
          ),
        )
        .limit(1);

      if (!token) {
        return null;
      }

      const [conflicting] = await db
        .select()
        .from(telegramLinks)
        .where(
          and(
            eq(telegramLinks.tenantId, input.tenantId),
            eq(telegramLinks.chatId, input.chatId),
            eq(telegramLinks.status, 'active'),
          ),
        )
        .limit(1);

      if (conflicting && conflicting.externalRef !== token.externalRef) {
        return null;
      }

      const [used] = await db
        .update(telegramLinkTokens)
        .set({ usedAt: input.at })
        .where(
          and(
            eq(telegramLinkTokens.id, token.id),
            eq(telegramLinkTokens.tenantId, input.tenantId),
            isNull(telegramLinkTokens.usedAt),
          ),
        )
        .returning({ id: telegramLinkTokens.id });

      if (!used) {
        return null;
      }

      const [link] = await db
        .insert(telegramLinks)
        .values({
          tenantId: input.tenantId,
          externalRef: token.externalRef,
          chatId: input.chatId,
          status: 'active',
          linkedAt: input.at,
          revokedAt: null,
          createdAt: input.at,
          updatedAt: input.at,
        })
        .onConflictDoUpdate({
          target: [telegramLinks.tenantId, telegramLinks.externalRef],
          set: {
            chatId: input.chatId,
            status: 'active',
            linkedAt: input.at,
            revokedAt: null,
            updatedAt: input.at,
          },
        })
        .returning();

      return link ? mapLink(link) : null;
    });
  }

  async findActiveLink(tenantId: string, externalRef: string): Promise<TelegramLink | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .select()
        .from(telegramLinks)
        .where(
          and(
            eq(telegramLinks.tenantId, tenantId),
            eq(telegramLinks.externalRef, externalRef),
            eq(telegramLinks.status, 'active'),
          ),
        )
        .limit(1);

      return row ? mapLink(row) : null;
    });
  }

  async revokeLink(tenantId: string, externalRef: string, at: Date): Promise<TelegramLink | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .update(telegramLinks)
        .set({ status: 'revoked', revokedAt: at, updatedAt: at })
        .where(
          and(
            eq(telegramLinks.tenantId, tenantId),
            eq(telegramLinks.externalRef, externalRef),
            eq(telegramLinks.status, 'active'),
          ),
        )
        .returning();

      return row ? mapLink(row) : null;
    });
  }
}
