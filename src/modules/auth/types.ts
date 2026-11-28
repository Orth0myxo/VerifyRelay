export const API_SCOPES = [
  'otp:request',
  'otp:verify',
  'otp:resend',
  'otp:status',
  'telegram:link',
  'admin',
] as const;

export type ApiScope = (typeof API_SCOPES)[number];

export type ApiKeyStatus = 'active' | 'revoked' | 'expired';

export type KeyEnvironment = 'live' | 'test';

export interface ApiKeyRecord {
  id: string;
  tenantId: string;
  keyId: string;
  keyHash: string;
  name: string;
  scopes: ApiScope[];
  status: ApiKeyStatus;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface CreateApiKeyInput {
  tenantId: string;
  keyId: string;
  keyHash: string;
  name: string;
  scopes: ApiScope[];
  expiresAt: Date | null;
  now: Date;
}

export interface IssueApiKeyInput {
  name: string;
  scopes?: ApiScope[];
  expiresAt?: Date | null;
  environment?: KeyEnvironment;
}

export const DEFAULT_API_KEY_SCOPES: ApiScope[] = [
  'otp:request',
  'otp:verify',
  'otp:resend',
  'otp:status',
];
