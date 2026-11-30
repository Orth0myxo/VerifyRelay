import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const tenantStatusEnum = pgEnum('tenant_status', ['active', 'suspended', 'disabled']);

export const apiKeyStatusEnum = pgEnum('api_key_status', ['active', 'revoked', 'expired']);

export const otpChannelEnum = pgEnum('otp_channel', ['sms', 'telegram']);

export const challengeStatusEnum = pgEnum('challenge_status', [
  'pending',
  'verified',
  'expired',
  'invalidated',
  'locked',
]);

export const deliveryStateEnum = pgEnum('delivery_state', [
  'queued',
  'processing',
  'accepted',
  'sent',
  'delivered',
  'failed',
  'expired',
  'unknown',
]);

export const telegramLinkStatusEnum = pgEnum('telegram_link_status', ['active', 'revoked']);

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  status: tenantStatusEnum('status').notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const tenantConfigs = pgTable('tenant_configs', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  otpLength: integer('otp_length').notNull().default(6),
  otpTtlSeconds: integer('otp_ttl_seconds').notNull().default(300),
  maxVerifyAttempts: integer('max_verify_attempts').notNull().default(5),
  resendCooldownSeconds: integer('resend_cooldown_seconds').notNull().default(60),
  maxResends: integer('max_resends').notNull().default(3),
  smsEnabled: boolean('sms_enabled').notNull().default(true),
  telegramEnabled: boolean('telegram_enabled').notNull().default(false),
  primaryProvider: text('primary_provider'),
  secondaryProvider: text('secondary_provider'),
  fallbackEnabled: boolean('fallback_enabled').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    keyId: text('key_id').notNull().unique(),
    keyHash: text('key_hash').notNull().unique(),
    name: text('name').notNull(),
    scopes: jsonb('scopes')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    status: apiKeyStatusEnum('status').notNull().default('active'),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'date' }),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [index('api_keys_tenant_idx').on(table.tenantId)],
);

export const otpChallenges = pgTable(
  'otp_challenges',
  {
    id: text('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    externalRef: text('external_ref'),
    channel: otpChannelEnum('channel').notNull(),
    destination: text('destination').notNull(),
    codeHash: text('code_hash').notNull(),
    codeLength: integer('code_length').notNull(),
    codeVersion: integer('code_version').notNull().default(1),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull(),
    resendCount: integer('resend_count').notNull().default(0),
    lastResentAt: timestamp('last_resent_at', { withTimezone: true, mode: 'date' }),
    status: challengeStatusEnum('status').notNull().default('pending'),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true, mode: 'date' }),
    invalidatedAt: timestamp('invalidated_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('otp_challenges_tenant_status_idx').on(table.tenantId, table.status),
    index('otp_challenges_tenant_external_idx').on(table.tenantId, table.externalRef),
    index('otp_challenges_expires_idx').on(table.expiresAt),
  ],
);

export const deliveryRecords = pgTable(
  'delivery_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    challengeId: text('challenge_id').notNull(),
    channel: otpChannelEnum('channel').notNull(),
    provider: text('provider').notNull(),
    providerMessageId: text('provider_message_id'),
    state: deliveryStateEnum('state').notNull().default('queued'),
    attempt: integer('attempt').notNull().default(1),
    maxAttempts: integer('max_attempts').notNull().default(3),
    codeVersion: integer('code_version').notNull().default(1),
    codeExpiresAt: timestamp('code_expires_at', { withTimezone: true, mode: 'date' }),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'date' }),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    requestAt: timestamp('request_at', { withTimezone: true, mode: 'date' }),
    queuedAt: timestamp('queued_at', { withTimezone: true, mode: 'date' }),
    processingAt: timestamp('processing_at', { withTimezone: true, mode: 'date' }),
    providerRequestAt: timestamp('provider_request_at', { withTimezone: true, mode: 'date' }),
    providerAcceptedAt: timestamp('provider_accepted_at', {
      withTimezone: true,
      mode: 'date',
    }),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'date' }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true, mode: 'date' }),
    failureCode: text('failure_code'),
    failureReason: text('failure_reason'),
    providerResponse: jsonb('provider_response'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('delivery_records_tenant_challenge_idx').on(table.tenantId, table.challengeId),
    index('delivery_records_provider_message_idx').on(table.providerMessageId),
    uniqueIndex('delivery_records_tenant_provider_message_idx')
      .on(table.tenantId, table.provider, table.providerMessageId)
      .where(sql`provider_message_id IS NOT NULL`),
  ],
);

export const telegramLinks = pgTable(
  'telegram_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    externalRef: text('external_ref').notNull(),
    chatId: text('chat_id').notNull(),
    status: telegramLinkStatusEnum('status').notNull().default('active'),
    linkedAt: timestamp('linked_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('telegram_links_tenant_external_idx').on(table.tenantId, table.externalRef),
    uniqueIndex('telegram_links_tenant_chat_active_idx')
      .on(table.tenantId, table.chatId)
      .where(sql`status = 'active'`),
  ],
);

export const telegramLinkTokens = pgTable(
  'telegram_link_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    externalRef: text('external_ref').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [index('telegram_link_tokens_expires_idx').on(table.expiresAt)],
);

export const webhookEndpointStatusEnum = pgEnum('webhook_endpoint_status', ['active', 'disabled']);

export const webhookDeliveryStatusEnum = pgEnum('webhook_delivery_status', [
  'pending',
  'delivering',
  'delivered',
  'failed',
]);

export const webhookEndpoints = pgTable(
  'webhook_endpoints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    description: text('description'),
    secretCiphertext: text('secret_ciphertext').notNull(),
    status: webhookEndpointStatusEnum('status').notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('webhook_endpoints_tenant_url_idx').on(table.tenantId, table.url),
    index('webhook_endpoints_tenant_status_idx').on(table.tenantId, table.status),
  ],
);

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    eventKey: text('event_key').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: webhookDeliveryStatusEnum('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    uniqueIndex('webhook_deliveries_event_idx').on(
      table.tenantId,
      table.endpointId,
      table.eventKey,
    ),
    index('webhook_deliveries_due_idx').on(table.tenantId, table.status, table.nextAttemptAt),
  ],
);
