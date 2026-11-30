import type {
  ConsumeTelegramLinkTokenInput,
  CreateTelegramLinkTokenInput,
  TelegramLink,
  TelegramLinkToken,
} from '../../../../modules/telegram/types.js';
import type { TelegramLinkStore } from '../../interfaces/telegram-link-store.js';

function cloneLink(link: TelegramLink): TelegramLink {
  return { ...link };
}

function cloneToken(token: TelegramLinkToken): TelegramLinkToken {
  return { ...token };
}

export class InMemoryTelegramLinkStore implements TelegramLinkStore {
  private readonly tokens = new Map<string, TelegramLinkToken>();
  private readonly links = new Map<string, TelegramLink>();

  async createLinkToken(input: CreateTelegramLinkTokenInput): Promise<TelegramLinkToken> {
    const token: TelegramLinkToken = {
      id: input.id,
      tenantId: input.tenantId,
      externalRef: input.externalRef,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      usedAt: null,
      createdAt: input.now,
    };
    this.tokens.set(token.tokenHash, token);
    return cloneToken(token);
  }

  async consumeLinkToken(input: ConsumeTelegramLinkTokenInput): Promise<TelegramLink | null> {
    const token = this.tokens.get(input.tokenHash);
    if (!token || token.tenantId !== input.tenantId || token.usedAt !== null) {
      return null;
    }
    if (token.expiresAt.getTime() <= input.at.getTime()) {
      return null;
    }

    const conflicting = this.findLinkByChatId(input.tenantId, input.chatId);
    if (conflicting && conflicting.externalRef !== token.externalRef) {
      return null;
    }

    token.usedAt = input.at;

    const existing = this.links.get(this.linkKey(input.tenantId, token.externalRef));
    if (existing) {
      existing.chatId = input.chatId;
      existing.status = 'active';
      existing.linkedAt = input.at;
      existing.revokedAt = null;
      existing.updatedAt = input.at;
      return cloneLink(existing);
    }

    const link: TelegramLink = {
      id: `link-${input.tenantId}-${token.externalRef}`,
      tenantId: input.tenantId,
      externalRef: token.externalRef,
      chatId: input.chatId,
      status: 'active',
      linkedAt: input.at,
      revokedAt: null,
      createdAt: input.at,
      updatedAt: input.at,
    };
    this.links.set(this.linkKey(input.tenantId, token.externalRef), link);
    return cloneLink(link);
  }

  async findActiveLink(tenantId: string, externalRef: string): Promise<TelegramLink | null> {
    const link = this.links.get(this.linkKey(tenantId, externalRef));
    return link && link.status === 'active' ? cloneLink(link) : null;
  }

  async revokeLink(tenantId: string, externalRef: string, at: Date): Promise<TelegramLink | null> {
    const link = this.links.get(this.linkKey(tenantId, externalRef));
    if (!link || link.status !== 'active') {
      return null;
    }
    link.status = 'revoked';
    link.revokedAt = at;
    link.updatedAt = at;
    return cloneLink(link);
  }

  private findLinkByChatId(tenantId: string, chatId: string): TelegramLink | undefined {
    for (const link of this.links.values()) {
      if (link.tenantId === tenantId && link.chatId === chatId && link.status === 'active') {
        return link;
      }
    }
    return undefined;
  }

  private linkKey(tenantId: string, externalRef: string): string {
    return `${tenantId}:${externalRef}`;
  }
}
