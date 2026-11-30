# Data Model

The PostgreSQL schema is defined twice and must be kept in sync:

- `src/infrastructure/database/schema.ts` — Drizzle ORM schema used by adapters.
- `migrations/*.sql` — authoritative DDL, constraints, indexes and RLS policies.
  `0001_init.sql` creates the schema; later files are additive and never edited after being
  applied.

There is no `drizzle-kit` dependency; migrations are plain SQL applied by
`npm run db:migrate`.

## Tables

| Table                  | Purpose                                           | Tenant-owned  |
| ---------------------- | ------------------------------------------------- | ------------- |
| `tenants`              | Customer account and status                       | yes (own row) |
| `tenant_configs`       | OTP policy, channel flags, provider preferences   | yes           |
| `api_keys`             | Hashed API keys, scopes, lifecycle                | yes           |
| `otp_challenges`       | Challenge id, code hash, expiry, attempts, status | yes           |
| `delivery_records`     | Delivery state machine, timestamps, provider ids  | yes           |
| `telegram_links`       | Tenant account reference → Telegram chat id       | yes           |
| `telegram_link_tokens` | Single-use, expiring linking tokens               | yes           |

`_migrations` is created by the runner and records applied migration names and checksums.

## Isolation model

Every tenant-owned table has `tenant_id` (except `tenants`, which uses `id`) and RLS enabled.
Two session settings drive policies:

- `app.tenant_id` — set per transaction by `withTenant()`.
- `app.api_key_id` — set per transaction by `withApiKeyLookup()` during authentication.

Helpers `app_current_tenant_id()` and `app_current_api_key_id()` read these settings safely
(empty or missing values yield `NULL`, so policies deny access).

`api_keys` has two permissive SELECT policies: tenant isolation and lookup by `key_id`.
The lookup policy allows the auth flow to resolve a presented key before a tenant is known;
the application still verifies the key hash in constant time.

### Role requirements

- Run migrations as the **table owner** (owner bypasses RLS unless `FORCE ROW LEVEL
SECURITY` is set).
- Run the application as **separate non-owner roles** so RLS is enforced: `otp_runtime` for
  the API and `otp_worker` for the worker.
- Only the worker role may execute the cross-tenant maintenance helpers.
- Never grant either runtime role `BYPASSRLS`.

## Key columns

### `otp_challenges`

- `id` — 128-bit opaque challenge id (not sequential).
- `code_hash` — keyed HMAC of `challengeId:code`; plaintext is never stored.
- `code_version` — starts at 1 and increments on each resend; delivery jobs carry the version
  so stale codes are suppressed. Added by `migrations/0003_delivery_orchestration.sql`.
- `expires_at` — computed at generation; delivery delay never extends it.
- `attempts` / `max_attempts` — verification attempt limits.
- `resend_count` — resend accounting.
- `last_resent_at` — timestamp of the most recent send; drives the resend cooldown.
  Added by `migrations/0002_challenge_last_resent_at.sql`.
- `status` — `pending`, `verified`, `expired`, `invalidated`, `locked`.

### `delivery_records`

- `state` — `queued`, `processing`, `accepted`, `sent`, `delivered`, `failed`, `expired`,
  `unknown`. Provider acceptance is not delivery.
- Timestamps at each stage (`request_at`, `queued_at`, `processing_at`,
  `provider_request_at`, `provider_accepted_at`, `sent_at`, `delivered_at`) localize latency.
- `idempotency_key` is unique to prevent duplicate sends.
- `provider_message_id` enables status reconciliation and webhook matching.
- `code_version` — challenge version this delivery belongs to; used to suppress superseded
  resend codes.
- `code_expires_at` — code expiry copied at enqueue time for a cheap worker-side check.
- `max_attempts` / `next_attempt_at` — retry budget and scheduled backoff.
- The code and destination are **not** stored; they travel only inside the encrypted queue
  payload.

### `api_keys`

- `key_id` — public lookup id embedded in the key.
- `key_hash` — SHA-256 of the full key; plaintext is shown once and never stored.
- `scopes` — JSON array of permission strings.
- `status` — `active`, `revoked`, `expired`.

## Personal data

Phone numbers (`otp_challenges.destination`), Telegram chat ids and customer account
references are personal data. Collect only what is required to deliver and verify a
challenge. Retention and deletion policies are defined in `docs/security/retention.md`.

## Migration workflow

```bash
DATABASE_URL=postgres://user:pass@host:5432/otp npm run db:migrate
```

The runner applies files in filename order inside a transaction, records a SHA-256 checksum,
and refuses to continue if an applied file changed. Add new files as
`migrations/0002_<description>.sql`; never edit an applied migration.

## Deferred

PostgreSQL integration tests are not yet run because no database is available on the
development host. Once supplied, verify: migrations `0001`–`0005` apply cleanly, RLS blocks
cross-tenant reads, the auth lookup works through `withApiKeyLookup`, and
`PostgresDeliveryStore` state transitions behave like the in-memory adapter.
