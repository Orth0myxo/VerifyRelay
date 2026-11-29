import type {
  ConsumeTelegramLinkTokenInput,
  CreateTelegramLinkTokenInput,
  TelegramLink,
  TelegramLinkToken,
} from '../../../modules/telegram/types.js';

export interface TelegramLinkStore {
  createLinkToken(input: CreateTelegramLinkTokenInput): Promise<TelegramLinkToken>;
  consumeLinkToken(input: ConsumeTelegramLinkTokenInput): Promise<TelegramLink | null>;
  findActiveLink(tenantId: string, externalRef: string): Promise<TelegramLink | null>;
  revokeLink(tenantId: string, externalRef: string, at: Date): Promise<TelegramLink | null>;
}
