import { randomUUID } from 'node:crypto';
import type { TelegramLinkStore } from '../../infrastructure/database/interfaces/telegram-link-store.js';
import { badRequest, internal, rateLimited } from '../../shared/errors/index.js';
import type { RateLimiter } from '../otp/rate-limiter.js';
import { rateLimitKey } from '../otp/rate-limiter.js';
import { createLinkTokenValue, hashLinkToken, parseLinkToken } from './link-token.js';
import type { TelegramLink } from './types.js';

export interface TelegramLinkingServiceOptions {
  store: TelegramLinkStore;
  botUsername: string;
  rateLimiter: RateLimiter;
  ttlSeconds?: number;
  tokenLimit?: number;
  tokenWindowSeconds?: number;
  now?: () => Date;
  newTokenId?: () => string;
}

export interface CreateTelegramLinkInput {
  tenantId: string;
  externalRef: string;
}

export interface TelegramLinkTokenResult {
  token: string;
  deepLink: string;
  expiresAt: Date;
}

export interface CompleteTelegramLinkInput {
  token: string;
  chatId: string;
}

export class TelegramLinkingService {
  private readonly store: TelegramLinkStore;
  private readonly botUsername: string;
  private readonly rateLimiter: RateLimiter;
  private readonly ttlSeconds: number;
  private readonly tokenLimit: number;
  private readonly tokenWindowSeconds: number;
  private readonly now: () => Date;
  private readonly newTokenId: () => string;

  constructor(options: TelegramLinkingServiceOptions) {
    if (!options.botUsername.trim()) {
      throw new Error('Telegram bot username is required');
    }
    this.store = options.store;
    this.botUsername = options.botUsername.replace(/^@/, '');
    this.rateLimiter = options.rateLimiter;
    this.ttlSeconds = options.ttlSeconds ?? 600;
    this.tokenLimit = options.tokenLimit ?? 5;
    this.tokenWindowSeconds = options.tokenWindowSeconds ?? 600;
    this.now = options.now ?? (() => new Date());
    this.newTokenId = options.newTokenId ?? (() => randomUUID());
  }

  async createLinkToken(input: CreateTelegramLinkInput): Promise<TelegramLinkTokenResult> {
    if (!input.tenantId.trim()) {
      throw badRequest('tenantId is required');
    }
    if (!input.externalRef.trim()) {
      throw badRequest('externalRef is required');
    }

    const now = this.now();
    const decision = await this.rateLimiter.consume(
      rateLimitKey('telegram-link', input.tenantId, input.externalRef),
      this.tokenLimit,
      this.tokenWindowSeconds,
      now,
    );

    if (!decision.allowed) {
      throw rateLimited('Too many Telegram link attempts', {
        retryAfterSeconds: decision.retryAfterSeconds,
      });
    }

    const token = createLinkTokenValue(input.tenantId);
    const expiresAt = new Date(now.getTime() + this.ttlSeconds * 1000);

    await this.store.createLinkToken({
      id: this.newTokenId(),
      tenantId: input.tenantId,
      externalRef: input.externalRef,
      tokenHash: hashLinkToken(token),
      expiresAt,
      now,
    });

    return {
      token,
      deepLink: `https://t.me/${this.botUsername}?start=${token}`,
      expiresAt,
    };
  }

  async completeLink(input: CompleteTelegramLinkInput): Promise<TelegramLink | null> {
    if (!/^-?\d{1,20}$/.test(input.chatId)) {
      throw badRequest('chatId must be a numeric Telegram chat id');
    }

    const parsed = parseLinkToken(input.token);
    if (!parsed) {
      return null;
    }

    return this.store.consumeLinkToken({
      tenantId: parsed.tenantId,
      tokenHash: parsed.tokenHash,
      chatId: input.chatId,
      at: this.now(),
    });
  }

  async getActiveLink(tenantId: string, externalRef: string): Promise<TelegramLink | null> {
    return this.store.findActiveLink(tenantId, externalRef);
  }

  async revokeLink(tenantId: string, externalRef: string): Promise<TelegramLink | null> {
    return this.store.revokeLink(tenantId, externalRef, this.now());
  }

  async resolveChatId(tenantId: string, externalRef: string): Promise<string | null> {
    const link = await this.store.findActiveLink(tenantId, externalRef);
    if (!link) {
      return null;
    }
    return link.chatId;
  }

  async requireChatId(tenantId: string, externalRef: string): Promise<string> {
    const chatId = await this.resolveChatId(tenantId, externalRef);
    if (!chatId) {
      throw internal('No active Telegram link for this recipient');
    }
    return chatId;
  }
}
