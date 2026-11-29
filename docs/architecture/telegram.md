# Telegram linking and delivery

Status: implemented in TASK 06. No live bot token is configured on the development host;
all tests use a fake HTTP client and an in-memory link store.

## Why linking is required

A Telegram bot cannot message a user by username, and a username does not prove ownership.
The service therefore stores a numeric **chat ID** obtained through a single-use deep-link
flow. See [ADR 0007](../decisions/0007-telegram-linking.md).

## Flow

1. Customer calls the linking API with `tenantId` and an application-owned `externalRef`
   (for example their user ID).
2. `TelegramLinkingService.createLinkToken` rate-limits the request and returns:
   - a short-lived token (default 10 minutes),
   - a `https://t.me/<bot>?start=<token>` deep link,
   - the expiry time.
3. The user opens the link and presses **Start**.
4. Telegram calls the bot webhook. `TelegramWebhookService` verifies
   `X-Telegram-Bot-Api-Secret-Token`, parses `/start <token>` and calls
   `TelegramLinkingService.completeLink`.
5. The token is consumed atomically and an active `telegram_links` row stores the chat ID.
   A confirmation message is sent best-effort; a failed confirmation does not undo the link.

## Token format

`tl` + tenant UUID as 32 hex characters + 24 base64url secret characters = 58 characters,
which fits Telegram's 64-character `start` payload limit.

- Only a SHA-256 hash of the full token is stored (`telegram_link_tokens.token_hash`).
- Tokens are single-use, expire after 10 minutes by default, and are rejected after use.
- The tenant ID is embedded to make the token lookup tenant-scoped under PostgreSQL RLS.
  It is an internal identifier, not a credential; the 144-bit secret is the credential.
- A token for one tenant cannot be completed under another tenant because the hash lookup
  is scoped by the embedded tenant.

## Data

| Table                  | Purpose                                               |
| ---------------------- | ----------------------------------------------------- |
| `telegram_link_tokens` | Hashed, expiring, single-use tokens                   |
| `telegram_links`       | Active/revoked chat-ID links per tenant + externalRef |

Both tables already existed in `migrations/0001_init.sql`; TASK 06 adds no migration.

## Delivery

`TelegramProvider` implements the same `Provider` contract as the SMS adapters:

- `sendMessage` calls `POST /bot<token>/sendMessage` with `chat_id` and the standard OTP
  text. Non-numeric destinations are rejected before any network call.
- `getMessageStatus` returns `unknown`: Telegram Bot API does not provide delivery receipts.
- Error mapping:
  - 429 → `transient_error` with `retryAfterSeconds`,
  - 5xx → `transient_error`,
  - 4xx (including blocked bot / chat not found) → `permanent_error`,
  - network failure → `unknown` (no automatic retry or failover).
- Telegram is enabled only when the tenant enables it and `resolveChatId` finds an active
  link. There is no username delivery and no silent channel fallback.

## Webhook security

- The bot webhook secret is compared in constant time against
  `X-Telegram-Bot-Api-Secret-Token`.
- Non-private chats, bot senders and updates without `/start <token>` are ignored.
- Invalid or reused tokens return `invalid_token`; the webhook does not reveal whether the
  token existed or expired.
- Replay protection for linking is inherent in single-use consumption. Delivery-status
  replay protection is not relevant because Telegram has no delivery callbacks.

## Configuration

| Variable                  | Purpose                                |
| ------------------------- | -------------------------------------- |
| `TELEGRAM_BOT_TOKEN`      | Bot API authentication                 |
| `TELEGRAM_BOT_USERNAME`   | Builds `t.me` deep links (without `@`) |
| `TELEGRAM_WEBHOOK_SECRET` | Verifies inbound bot updates           |
| `TELEGRAM_BASE_URL`       | Local Bot API/mock override            |

## HTTP routes

- `POST /v1/telegram/links` creates a link token (scope `telegram:link`).
- `DELETE /v1/telegram/links/:externalRef` revokes a link.
- `POST /v1/webhooks/telegram` receives bot updates and verifies
  `X-Telegram-Bot-Api-Secret-Token`.

## Not yet done

- No live bot token, real chat or real message has been exercised.
- Postgres `TelegramLinkStore` is typechecked only, like the other Postgres adapters.
- `TelegramProvider.validateWebhook` verifies the secret but returns `null` because Telegram
  bot updates are linking events, not delivery-status events. `TelegramWebhookService` owns
  the update handling.
