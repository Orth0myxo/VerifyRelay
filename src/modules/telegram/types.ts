export type TelegramLinkStatus = 'active' | 'revoked';

export interface TelegramLink {
  id: string;
  tenantId: string;
  externalRef: string;
  chatId: string;
  status: TelegramLinkStatus;
  linkedAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TelegramLinkToken {
  id: string;
  tenantId: string;
  externalRef: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

export interface CreateTelegramLinkTokenInput {
  id: string;
  tenantId: string;
  externalRef: string;
  tokenHash: string;
  expiresAt: Date;
  now: Date;
}

export interface ConsumeTelegramLinkTokenInput {
  tenantId: string;
  tokenHash: string;
  chatId: string;
  at: Date;
}
