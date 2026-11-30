# Implementation Log

This file is the **authoritative continuation log** for every agent working on this
repository. Update it after each meaningful change. Read it before making changes so that
completed work is not repeated or reverted.

---

## 1. How to continue (read this first)

1. Read the master specification provided by the product owner.
2. Read [docs/architecture/overview.md](./docs/architecture/overview.md) and the ADRs in
   [docs/decisions](./docs/decisions).
3. Read this file top to bottom.
4. Inspect the repository state: `git log --oneline -10`, `git status`.
5. Work strictly in task order. Do not start a task until the previous task's completion
   criteria are met and recorded here.
6. Write tests alongside implementation.
7. Record every change in this file, including deviations and outstanding work.

---

## 2. Environment

| Item       | Value                                                               |
| ---------- | ------------------------------------------------------------------- |
| Host       | Android/proot Ubuntu 26.04, arm64                                   |
| RAM        | ~3.5 GB total, low headroom — keep the toolchain light              |
| Node.js    | v22.23.3 (LTS)                                                      |
| npm        | 10.9.9                                                              |
| git        | 2.53.0                                                              |
| PostgreSQL | Not installed (deferred)                                            |
| Redis      | Not installed (deferred)                                            |
| Docker     | Not installed; container validation via GitHub Actions from TASK 10 |
| GitHub     | Remote `Orth0myxo/otp-infrastructure`; CI run `46289713000` green   |

Current validation session: Windows, Node `v24.18.0`, npm `11.16.0`; Docker, PostgreSQL and
Redis are still unavailable locally.

**Constraint:** the phone environment must stay lightweight. Do not add local Docker,
Postgres or Redis as a development dependency. Integration tests run only when services
are supplied; container tests run in CI.

---

## 3. Locked decisions

See ADRs for rationale.

| Area             | Decision                                                      | ADR  |
| ---------------- | ------------------------------------------------------------- | ---- |
| Architecture     | Modular monolith, one deployable image, replaceable adapters  | 0001 |
| OTP storage      | Keyed HMAC-SHA256 over `challengeId:code`, pepper outside DB  | 0002 |
| Challenge ID     | 128-bit opaque random identifier                              | 0002 |
| Tenant isolation | App-layer scoping + PostgreSQL RLS defense-in-depth           | 0003 |
| Storage          | Storage interfaces; Postgres adapter first; Mode A/B          | 0004 |
| Providers        | Common interface; idempotency; no auto-failover on timeout    | 0005 |
| Deployment       | Multi-stage image; api/worker entrypoints; CI container tests | 0006 |
| Telegram         | Deep-link linking, single-use tokens, chat-ID delivery        | 0007 |
| Testing          | Unit first; integration deferred until services supplied      | 0008 |
| Observability    | Pino structured logs; OpenTelemetry in TASK 08                | 0009 |
| Delivery jobs    | AES-256-GCM payloads; `codeVersion` suppresses stale resends  | 0011 |

---

## 4. Task tracker

| Task    | Description                        | Status   | Notes                                                         |
| ------- | ---------------------------------- | -------- | ------------------------------------------------------------- |
| TASK 00 | Architecture and specification     | Complete | Docs + ADRs written                                           |
| TASK 01 | Project foundation                 | Complete | 19 tests; health verified                                     |
| TASK 02 | Database and tenant foundation     | Complete | 59 tests; PG runtime pending                                  |
| TASK 03 | Core OTP engine                    | Complete | 82 tests; PG adapter untested                                 |
| TASK 04 | Queue and delivery orchestration   | Complete | 123 tests; Redis/PG pending                                   |
| TASK 05 | SMS provider integrations          | Complete | 160 tests; no live SMS                                        |
| TASK 06 | Telegram integration               | Complete | 190 tests; no live bot                                        |
| TASK 07 | External integration and webhooks  | Complete | 213 tests; no live endpoint                                   |
| TASK 08 | Security and monitoring            | Complete | 219 tests                                                     |
| TASK 09 | Docker and deployment              | Complete | 228 tests at completion; container CI green                   |
| TASK 10 | Integration documentation          | Complete | OpenAPI + quickstart                                          |
| TASK 11 | Final testing and audit            | Complete | Deferred integration recorded                                 |
| TASK 12 | CI integration and container tests | Complete | CI run `46289713000` passed verify, integration and container |

---

## 5. Completed work

### TASK 00 — Architecture and specification

- Captured product requirements, scope and non-goals.
- Locked the technology stack.
- Wrote architecture overview and module boundaries.
- Wrote ADRs 0001–0009.
- Established the testing strategy and environment constraints.

### TASK 01 — Project foundation

- npm project, TypeScript strict (ESM/NodeNext), build and dev scripts.
- ESLint 9 flat config + Prettier; all files formatted.
- Zod-validated environment configuration (empty strings treated as unset).
- Shared `AppError` model, error codes and standard success/error envelopes.
- Fastify app factory with request IDs, central error handler and 404 envelope.
- Pino structured logging with redaction of secrets and OTPs.
- `/v1/health` and `/v1/ready` endpoints.
- Vitest configuration with 19 passing unit tests.
- `.env.example` and `AGENTS.md`.

Verified: `lint`, `typecheck`, `format:check`, `build`, `test` (19/19) and a live boot
returning HTTP 200 from `/v1/health` and `/v1/ready`.

### TASK 02 — Database and tenant foundation

- Drizzle schema for tenants, tenant configs, API keys, OTP challenges, delivery records,
  Telegram links and Telegram linking tokens.
- Handwritten SQL migration `migrations/0001_init.sql` with constraints, indexes and
  row-level security.
- RLS isolation policies for every tenant-owned table plus an `api_keys_lookup` policy for
  authentication.
- Migration runner with checksum tracking (`npm run db:migrate`); no `drizzle-kit`
  dependency.
- Lazy PostgreSQL connection factory and readiness-probe integration.
- Storage interfaces (`TenantStore`, `ApiKeyStore`) with Postgres and in-memory adapters.
- Tenant service: tenant creation, config defaults/validation, API-key issue/revoke/rotate.
- API-key generation/hash/parse/verify plus Fastify authentication and scope hooks.
- 40 new unit tests (59 total) covering keys, config, tenancy, auth, readiness and migration
  invariants.

Verified: `typecheck`, `lint`, `format:check`, `build`, `test` (59/59); live readiness
returns 200 without a database and 503 when a configured database is unreachable.

### TASK 03 — Core OTP engine

- Secure numeric OTP generation (4–10 digits) and 128-bit opaque challenge ids.
- HMAC-SHA256 hashing over `challengeId:code` with an external pepper; constant-time
  verification; the service refuses a pepper shorter than 16 characters.
- `ChallengeStore` interface with in-memory and Postgres adapters.
- `OtpService` request/verify/resend lifecycle:
  - request invalidates prior pending challenges for the same recipient;
  - verify enforces expiry, attempt limits, status transitions and single use;
  - resend reuses the challenge id, rotates the hash, resets attempts, extends expiry and
    enforces cooldown/max resends.
- `RateLimiter` interface with an in-memory adapter and hashed cache keys; per-destination,
  per-tenant and per-challenge defaults.
- `last_resent_at` column added via `migrations/0002_challenge_last_resent_at.sql` and
  `schema.ts`.
- `rateLimited()` now accepts structured `details` (used for `retryAfterSeconds`).
- 23 new unit tests (82 total) covering generation, hashing, invalidation, verification,
  locking, expiry, resend rotation/cooldown/limits, tenant isolation, rate limits, policy
  mapping and input validation.
- Engine documentation in `docs/architecture/otp-engine.md`; data-model notes updated.

Verified: `typecheck`, `lint`, `format:check`, `build`, `test` (82/82). The Postgres
challenge adapter is typechecked only; it has not run against a live database.

### TASK 04 — Queue and delivery orchestration

- Delivery domain: `DeliveryRecord`, state machine, terminal-state rules and idempotency key
  (`otp:<challengeId>:v<codeVersion>`).
- `DeliveryStore` interface with in-memory and Postgres adapters; delivery record covers
  request/queue/processing/provider-accepted/sent/delivered timestamps, attempt budget,
  next-attempt time, code version and failure fields.
- `DeliveryQueue` interface with a deterministic in-memory adapter and a BullMQ/Redis adapter
  plus a BullMQ worker wrapper (both typechecked only).
- AES-256-GCM `PayloadCipher`; the whole job payload (code + destination) is encrypted before
  it enters the queue. `QUEUE_ENCRYPTION_KEY` added to env validation and `.env.example`.
- `DeliveryService` enqueue/process lifecycle:
  - duplicate enqueue is idempotent per challenge version;
  - worker checks tenant, challenge status, expiry and code version;
  - provider outcomes: accepted, transient (retry with backoff), permanent (fail) and unknown
    (dead-letter, no auto-retry/failover);
  - superseded resend codes are marked `expired` / `code_superseded`;
  - exhausted retries become `failed` / `retry_exhausted`.
- `code_version` added to challenges and delivery records via
  `migrations/0003_delivery_orchestration.sql`; resend increments it.
- `RedisRateLimiter` using an atomic `INCR` + `PEXPIRE` Lua script.
- Provider contract (`sendMessage`, `getMessageStatus`, `validateWebhook`,
  `normalizeResponse`) from ADR 0005; TASK 04 tests use a fake provider.
- 41 new unit tests (123 total) covering state transitions, encryption, idempotency, queue
  behavior, delivery store transitions, retries, dead letters, superseded/expired/verified
  suppression, tenant isolation and Redis rate limiting.
- Docs: `docs/architecture/delivery-orchestration.md` and ADR 0011; data-model, OTP-engine and
  README updated.

Verified: `typecheck`, `lint`, `format:check`, `build`, `test` (123/123). Redis/BullMQ and
Postgres delivery adapters are typechecked only; no live Redis or PostgreSQL was available.

### TASK 05 — SMS provider integrations

- `FetchHttpClient` with `AbortController` timeouts and safe JSON parsing.
- `TermiiProvider` (`POST /api/sms/send`) and `AfricasTalkingProvider`
  (`POST /version1/messaging`) implementing the full `Provider` contract.
- Error normalization: 408/429/5xx → `transient_error`, other 4xx and provider rejections →
  `permanent_error`, timeouts/network failures → `unknown` (no automatic retry or failover,
  per ADR 0005).
- `selectSmsProviderName` applies tenant config: enabled flag, explicit provider, primary,
  then secondary only when fallback is enabled and the provider is registered.
- `ProviderRegistry` and `createProviderRegistry(env)` build only fully configured providers
  from `TERMII_*` / `AFRICASTALKING_*` variables; sandbox base URLs are configurable.
- HMAC-SHA256 webhook verification (hex or base64, optional `sha256=` prefix) and
  `ProviderWebhookService` idempotent reconciliation by `(tenantId, providerMessageId)`.
- `DeliveryStore.findByProviderMessageId` added to the interface, in-memory adapter and
  Postgres adapter.
- Env validation and `.env.example` extended with provider base URLs and webhook secrets.
- 37 new unit tests (160 total) covering send success/failure classes, timeouts, status
  mapping, webhook signature accept/reject, reconciliation/idempotency, selection rules and
  registry construction. All provider HTTP calls use a fake client.
- Docs: `docs/architecture/providers.md`; README and delivery docs updated.

Verified: `typecheck`, `lint`, `format:check`, `build`, `test` (160/160). No live provider
account was used; no real SMS was sent. Provider callbacks are not routed yet.

### TASK 06 — Telegram integration

- `TelegramLinkStore` interface with in-memory and Postgres adapters for
  `telegram_link_tokens` and `telegram_links` (tables already existed in migration `0001`).
- 58-character deep-link tokens (`tl` + tenant UUID hex + 24 base64url secret chars) that fit
  Telegram's 64-character `start` payload; only SHA-256 hashes are stored. Tokens are
  single-use, expire after 10 minutes by default and are rate limited per recipient.
- `TelegramLinkingService`: token creation, deep link, atomic consumption, active-link lookup,
  revocation, `resolveChatId` / `requireChatId`, and chat-conflict protection.
- `TelegramBotClient` and `TelegramProvider`: numeric chat-ID validation, OTP send, 429
  `retry_after`, 5xx transient, 4xx permanent (blocked bot), network `unknown`, and
  `getMessageStatus = unknown` because Telegram has no delivery receipts.
- `TelegramWebhookService`: constant-time `X-Telegram-Bot-Api-Secret-Token` check, `/start`
  parsing, private-chat/bot filtering, best-effort confirmation message and idempotent
  single-use token consumption.
- `createTelegramProvider` / `createTelegramServices` factories plus
  `TELEGRAM_BOT_USERNAME` and `TELEGRAM_BASE_URL` env fields.
- 30 new unit tests (190 total) covering tokens, expiry/reuse, tampering, chat conflicts,
  rate limits, revocation, send/error classification, webhook auth and linking outcomes.
- Docs: `docs/architecture/telegram.md`; provider docs, README and env template updated.

Verified: `typecheck`, `lint`, `format:check`, `build`, `test` (190/190). No live bot token,
real chat or real Telegram message was used. Bot webhook routes are not wired yet.

### TASK 07 — External integration and outbound webhooks

- Confirmed Mode A boundary: no customer database credentials; integration is REST + signed
  outbound webhooks, while challenge/delivery data stays in the service store.
- `WebhookStore` interface with in-memory and Postgres adapters for `webhook_endpoints` and
  the `webhook_deliveries` outbox; migration `0004_outbound_webhooks.sql` adds RLS-protected
  tables and indexes.
- `OutboundWebhookService`: endpoint registration with encrypted per-endpoint signing
  secrets, idempotent fan-out by `(tenantId, endpointId, eventKey)`, tenant-scoped
  `FOR UPDATE SKIP LOCKED` claiming, delivery, retry scheduling and failure handling.
- Signature format `t=<unix>,v1=<hex HMAC-SHA256>` over `${timestamp}.${rawBody}` with
  `X-OTP-Event-Id`, `X-OTP-Event-Type`, `X-OTP-Timestamp` and `X-OTP-Signature`; reference
  verifier enforces a 300-second window.
- Retry policy: 2xx delivered; 408/429/5xx and network failures retry with 30s exponential
  backoff capped at 1 hour (or `Retry-After`); 3xx/other 4xx fail permanently; default budget
  5 attempts.
- SSRF controls: HTTPS-only (optional insecure dev mode), default port, no URL credentials,
  private/loopback/link-local/CGNAT/metadata blocking, DNS re-resolution before every
  attempt, no redirects, optional host allowlist.
- Env: `WEBHOOK_ENCRYPTION_KEY`, `WEBHOOK_ALLOWED_HOSTS`, `WEBHOOK_ALLOW_INSECURE` plus a
  `createOutboundWebhookService` factory.
- 23 new unit tests (213 total) covering URL policy, signatures/replay window, endpoint
  secrets, fan-out idempotency, delivery, retries, permanent failures, retry budget,
  disabled endpoints and tenant isolation.
- Docs: `docs/architecture/webhooks.md`; README, provider docs and threat model updated.

Verified: `typecheck`, `lint`, `format:check`, `build`, `test` (213/213). No live customer
endpoint was called. Routes and the outbox worker are not wired yet.

### TASK 08 — Security and monitoring

- Upgraded `zod` to 4.6.7, removing the high-severity advisory; `npm audit --omit=dev`
  now reports 0 vulnerabilities.
- Provider callback hardening: event-age window (default 1 hour) and an in-memory replay
  guard keyed by provider + message id + status + occurredAt; stale/replayed events are
  rejected or reported as unchanged before state transitions.
- Added a dependency-free Prometheus `MetricsRegistry`, request instrumentation
  (`http_requests_total`, `http_request_duration_seconds`) and `GET /v1/metrics`
  (disable with `METRICS_ENABLED=false`).
- Added global security headers (`x-content-type-options`, `x-frame-options`,
  `referrer-policy`, `cache-control: no-store`) and kept request IDs.
- Documented monitoring/alert starting points, retention defaults, deletion workflow and
  secret-rotation impact in `docs/operations/monitoring.md` and
  `docs/security/retention.md`.
- 6 new unit tests (219 total) covering metric rendering, the metrics endpoint, disabling it,
  security headers, stale provider events and replay behavior.
- Updated README, threat model, env template and Implementation log.

Verified: `typecheck`, `lint`, `format:check`, `build`, `test` (219/219), and
`npm audit --omit=dev` (0 vulnerabilities). Delivery/queue/provider metrics and the
scheduled retention job are not wired yet.

### TASK 09 — Docker and deployment

- Added `src/composition/container.ts`:
  - selects Postgres stores when `DATABASE_URL` is set, otherwise in-memory stores;
  - selects Redis rate limiting and BullMQ queue when `REDIS_URL` is set;
  - builds the provider registry, Telegram services, provider webhook service and outbound
    webhook service;
  - enforces `OTP_HASH_PEPPER` and `QUEUE_ENCRYPTION_KEY` at composition time.
- Wired `src/server.ts` to the container and registered OTP, provider callback, Telegram,
  webhook endpoint and metrics routes.
- Added `src/worker.ts` for the BullMQ delivery consumer, outbound webhook outbox poll and
  scheduled retention; intervals are `WEBHOOK_WORKER_INTERVAL_SECONDS` (default 10) and
  `RETENTION_INTERVAL_SECONDS` (default 3600).
- Added `src/cli/bootstrap.ts` to create a tenant and initial API key.
- Added migration `0005_maintenance_functions.sql`, maintenance stores and
  `RetentionService`; the worker reaps stale `delivering` webhook rows and deletes expired
  terminal rows through security-definer functions.
- Added raw-body parsing for provider/Telegram webhook signature verification.
- Added a multi-stage non-root `Dockerfile`, `.dockerignore`, and Compose stack with
  PostgreSQL, Redis, migration gate, API and worker health/dependency conditions.
- Added GitHub Actions `verify` and `container` jobs; the container job runs
  `docker compose config/build/up`, readiness, health, metrics and tenant bootstrap smoke
  checks.
- Added worker tuning variables to `.env.example`.
- 9 additional tests (228 total), mainly OTP HTTP routes, container composition and
  retention.

Verified locally: `format:check`, `lint`, `typecheck`, `build`, `test` (228/228). Docker and
GitHub Actions could not run on this host.

### TASK 10 — Integration documentation

- Added `docs/api/openapi.yaml` covering health/readiness/metrics, OTP request/resend/verify,
  provider callbacks, Telegram linking/webhook, webhook endpoints and the error envelope.
- Added `docs/integration/quickstart.md` with bootstrap, authentication, request/verify/resend
  and webhook registration examples.
- Added `docs/deployment/docker.md` with required secrets, Compose startup, migration,
  bootstrap, worker and health checks.
- Added `docs/testing/deferred-integration-tests.md` with the full deferred test matrix,
  exact service/credential requirements and commands.
- Added `docs/testing/otp-infrastructure.postman_collection.json` with variable-only auth,
  OTP, Telegram, provider callback and outbound webhook requests; it contains no secrets.
- Updated README and architecture/security/operations docs to remove stale “not wired” and
  TASK 09 deferral claims.

### TASK 11 — Final testing and audit

- Raised Vitest `testTimeout`/`hookTimeout` from 20s to 60s because the first cold-start test
  can exceed 20s when the full suite runs in parallel on this host; steady-state tests remain
  fast. The suite passed 228/228 at that point (246/246 after this change set).
- Ran `format:check`, `lint`, `typecheck`, `build`, `test` and
  `npm audit --omit=dev`; no production vulnerabilities were reported.
- Recorded Docker, PostgreSQL, Redis, provider, Telegram and outbound-webhook validation as
  deferred in `docs/testing/deferred-integration-tests.md`.
- Confirmed no stale “not wired”/“deferred to TASK 09” claims remain in `docs/`.

### TASK 12 - CI integration and container validation

- Added `vitest.integration.config.ts` with sequential execution and 60s test/hook timeouts;
  integration tests live under `tests/integration/` and skip when `DATABASE_URL` or
  `REDIS_URL` is absent.
- Added `test:unit` and `test:integration` scripts. `vitest.config.ts` now includes only
  `tests/unit/**/*.test.ts`.
- Added shared integration helpers for database/Redis URLs, migrations, unique fixtures,
  RLS role setup/teardown and tenant cleanup.
- Added PostgreSQL integration coverage:
  - migration checksums, idempotency, failed-migration rollback and checksum-mismatch refusal;
  - RLS cross-tenant read/write isolation and API-key lookup isolation using a non-owner
    `NOLOGIN` role via `SET ROLE`;
  - tenant, API key, challenge, delivery, Telegram, webhook and maintenance adapters;
  - retention deletes, pending retention, stale webhook lease requeue and due-tenant lookup.
- Added Redis integration coverage for atomic rate limiting, shared counters, window reset,
  BullMQ enqueue/process, delayed retry, job-id deduplication and dead-letter handling.
- Added an API integration flow using Postgres stores, Redis rate limiting, BullMQ and a fake
  provider: request, worker acceptance, verify, destination `RATE_LIMITED`, and tenant
  isolation. Cross-tenant verify returns HTTP `200` with `data.status: "not_found"`; the test
  asserts the actual behavior.
- Added `tests/unit/modules/providers/replay-guard.test.ts` documenting the in-memory replay
  guard and its cross-instance limitation.
- Rewrote `.github/workflows/ci.yml` as sequential `verify` -> `integration` -> `container`
  jobs with npm caching, concurrency cancellation, timeouts and throwaway secrets. The
  integration job runs PostgreSQL 16 and Redis 7 services, applies migrations, then runs the
  integration suite. The container job validates Compose services/images, builds and starts
  the stack, checks readiness/health/metrics and worker process, verifies non-root execution,
  runs a credential-redacted bootstrap smoke check, prints logs on failure and tears down.
- Updated `docs/testing/deferred-integration-tests.md` to record implemented coverage, CI
  commands, remaining live-provider gaps and the Compose owner-role limitation.
- Pushed the workflow and observed GitHub Actions run `46289713000` on `main`: `verify`
  passed with 231/231 unit tests, `integration` passed 24/24 tests against PostgreSQL 16 and
  Redis 7, and `container` built and ran the Compose stack, including the worker process and
  credential-redacted bootstrap smoke check.
- The first CI run exposed raw `timestamptz` parameters passed to `postgres.js` as JavaScript
  `Date` objects. Fixed `PostgresMaintenanceStore` and `PostgresWebhookStore` to pass ISO
  strings, and updated the retention test to parse the raw timestamp string returned by
  `postgres.js`.

Verified locally after the changes: `typecheck`, `lint`, `test:unit` (231/231),
`prettier --check --end-of-line auto .`, `build`, and `npm audit --omit=dev` (0
vulnerabilities). Local PostgreSQL, Redis and Docker remain unavailable; CI supplies them.

---

### 5.1 Post-review backend fixes (current change set)

- Fixed Telegram OTP linking failures: `TelegramLinkingService.requireChatId` now raises a
  `400 VALIDATION_ERROR` for a missing/revoked link instead of a `500`; genuine internal
  errors still map to `500`. The OTP route now receives `telegram.linking` from the app
  composition root.
- Fixed resend provider selection: resend reuses the latest delivery provider when it is
  still registered and the channel matches, then falls back to tenant primary/fallback
  configuration. This preserves an explicit request-time provider across resend.
- Added destination masking for OTP request/resend responses. Full destinations remain only
  in storage and encrypted delivery payloads; request/resend expose the masked form and
  status omits the destination entirely.
- Added `GET /v1/otp/:challengeId/status` with `otp:status`, returning challenge status and
  latest delivery state/provider/attempt/timestamps/failure code. It omits destination, OTP
  code, hashes, provider message id and failure reason; cross-tenant/unknown ids return 404.
- Added `DeliveryStore.findByChallengeId` to in-memory and Postgres stores, ordered by code
  version, creation time and id.
- Added `DeliveryEventPublisher` and `WebhookDeliveryEventPublisher`. Delivery and provider
  webhook transitions now publish `otp.delivery.<state>` events through the outbox for
  queued/accepted/sent/delivered/failed/expired/unknown. Event keys are
  `delivery:<deliveryId>:<state>`; payloads exclude destination, code, hashes and failure
  reason. Publisher failures are isolated via optional `onEventError`.
- Added a non-owner runtime role: `deploy/postgres/runtime-role.sql`, Compose
  `runtime-role` service, separate `POSTGRES_RUNTIME_USER`/`POSTGRES_RUNTIME_PASSWORD`, and
  runtime `DATABASE_URL` for API/worker. Migrations and bootstrap remain owner-only; CI
  bootstraps through the `migrate` service and checks that the runtime role cannot read
  `_migrations`.
- Updated OpenAPI, integration quickstart, Docker deployment docs, architecture webhook /
  delivery docs, `.env.example`, Postman collection, and regression tests.
- Verification for this change set: `npm run format:check`, `npm run lint`,
  `npm run typecheck`, `npm run build` and `npm test` pass (`295/295` tests).
  `npm audit --omit=dev` could not reach the npm audit endpoint from this host; it is not a
  reported vulnerability result and should be rerun in CI. Docker/Compose and live
  PostgreSQL/Redis/provider validation remain deferred; no live SMS/Telegram or provider
  charges were used. Changes are ready for review.

## 6. Next task

The previous CI run passed all three jobs; the rebased branch must pass the same jobs.
Remaining validation is live-provider and production-role checks:

- PostgreSQL 16+ for migrations `0001`–`0006`, RLS checks, Postgres stores and retention.
- Redis 7+ for rate limiting, BullMQ delivery jobs and the worker.
- Live/sandbox Termii and Africa's Talking credentials for real SMS and callbacks.
- A Telegram bot token and public HTTPS webhook for linking/delivery.
- A public HTTPS receiver for outbound webhook tests.
- Docker/Compose for container validation; the CI `container` job passes, but local Docker
  validation remains unavailable.

---

## 7. Next steps

1. Validate the non-owner runtime roles against a live PostgreSQL instance for production-like RLS validation.
2. Supply provider and Telegram credentials only when real delivery testing is approved.
3. Keep this log updated after every change.

---

## 8. Known limitations and deviations

- Docker is not installed on the development host. The CI `container` job builds and runs the
  stack successfully, but the Dockerfile and Compose stack have not been executed locally.
- Integration tests run in CI with PostgreSQL/Redis and passed 24/24 in run `46289713000`.
  They still skip locally when services are absent; unit tests remain mandatory.
- GitHub Actions run `46289713000` passed on `main`; future changes must be revalidated in CI.
- Compose runs the API and worker as non-owner runtime roles; migrations and bootstrap run as
  the owner. RLS tests use separate non-owner roles via `SET ROLE`. Production must use the
  same owner/runtime split.
- Cross-tenant OTP verification returns HTTP `200` with `data.status: "not_found"`, not `404`.
- Real SMS testing is budget-capped (₦5,000) and must not be treated as proof of delivery
  unless provider delivery receipts are recorded.
- npm's optional-dependency bug omitted `@rollup/rollup-linux-arm64-gnu` and
  `@esbuild/linux-arm64`. They were installed explicitly at the locked versions. If a clean
  install omits them again, install those exact versions.
- Vitest `testTimeout`/`hookTimeout` are 60s because the first cold-start test can exceed 20s
  when the full suite runs in parallel on this host; steady-state tests run in ~20ms.
- Fastify 5 requires an existing Pino instance via `loggerInstance`, not `logger`. The app
  factory casts the result to the default `FastifyInstance` type to keep the public type
  stable.
- Do not pipe npm output to `tail` in this shell; the stream stays open and the command
  hangs. Run scripts directly.
- TASK 02–09 Postgres adapters and migrations `0001`–`0006` are covered by the integration
  suite, which passes in CI. They have not been run against a locally installed PostgreSQL;
  run `npm run db:migrate` once a database is available.
- Migrations are handwritten SQL with a checksum runner; `drizzle-kit` is intentionally not
  a dependency. Keep `schema.ts` and `migrations/*.sql` in sync manually.
- RLS assumes the runtime connects as a non-owner role. Table owners bypass RLS; run
  migrations as the owner and use a separate non-owner role at runtime.
- The `api_keys_lookup` RLS policy relies on `app.api_key_id` being set per transaction;
  `withApiKeyLookup` does this before the auth query.
- `PostgresChallengeStore` and `PostgresDeliveryStore` are covered by
  `tests/integration/database/stores.test.ts`, which passes in CI.
  Apply migrations `0002`–`0006` before starting against an existing `0001` database.
- `OtpService.requestOtp` invalidates prior active challenges and then inserts the new one as
  two store calls. A failure between them can leave the recipient without an active
  challenge; the API layer does not wrap them in a transaction.
- Resend reuses the challenge id; stale queued jobs are suppressed by `codeVersion` and marked
  `expired` / `code_superseded`. The engine does not cancel queue jobs.
- `RedisRateLimiter`, `BullMQDeliveryQueue` and `createBullMQDeliveryWorker` are covered by
  `tests/integration/redis/`, which passes in CI. The in-memory limiter/queue remain the
  locally tested implementations.
- Delivery jobs are AES-256-GCM encrypted before entering Redis. `QUEUE_ENCRYPTION_KEY` must
  be shared by API and worker; rotating or losing it strands queued jobs. It is enforced at
  composition time.
- TASK 05 adds real Termii and Africa's Talking adapters, but no live account has been used.
  No real delivery is claimed. Provider callback routes are wired but signatures and event
  payloads still need live confirmation.
- Termii and Africa's Talking webhook HMAC schemes are assumptions documented in
  `docs/architecture/providers.md`; confirm header names and signing rules against live
  provider documentation before enabling callbacks. Event-age and replay checks are
  implemented in TASK 08, but provider signatures still need live confirmation.
- Telegram linking and delivery are implemented, but no live bot token, chat or message has
  been exercised. Linking tokens embed the tenant UUID (not a secret) so the token hash can
  be looked up under RLS; the 144-bit secret remains the credential.
- Telegram bot updates are linking events, not delivery receipts. `TelegramProvider`
  validates the webhook secret but returns `null`; `TelegramWebhookService` owns `/start`
  handling. There is no Telegram delivery-status reconciliation.
- Outbound webhook routes and the outbox worker are wired, and delivery transitions now
  publish events. Postgres `WebhookStore` is covered by
  `tests/integration/database/stores.test.ts`, which passes in CI, but no live customer
  endpoint has been called; delivery-event publication is covered by unit tests with fake
  publishers.
- `WEBHOOK_ENCRYPTION_KEY` must be stable; losing it makes stored endpoint secrets
  undecryptable. Endpoint secret rotation requires creating a new endpoint.
- The worker reaps webhook rows stuck in `delivering` after 10 minutes. Event type schemas
  and payload validation are not implemented; callers must keep OTP plaintext and
  credentials out of `data`.
- The provider replay guard is in-memory per process. Multi-instance deployments need a
  shared store (Redis) for cross-instance replay protection.
- `npm audit --omit=dev` reports 0 vulnerabilities after the zod 4.6.7 upgrade. `bullmq@6.7.10`
  and `ioredis@6.1.0` remain from TASK 04.
- ADR 0009 named OpenTelemetry. TASK 08 uses a lightweight Prometheus registry/endpoint
  instead; OTel SDK/exporter integration and delivery/queue/provider metrics remain deferred.
- Retention defaults are documented in `docs/security/retention.md`; the worker runs the
  scheduled cleanup, and the functions are covered by
  `tests/integration/database/retention.test.ts`, which passes in CI.
- `WORKER_CONCURRENCY`, `WEBHOOK_WORKER_INTERVAL_SECONDS` and `RETENTION_INTERVAL_SECONDS`
  are read directly from `process.env` in the worker rather than validated by `envSchema`.
  Validate them before production tuning.
- When `DATABASE_URL` or `REDIS_URL` is absent, the container falls back to in-memory stores
  and queue. That is useful for local/unit runs but is not production-safe.
- The OTP request route enqueues delivery after inserting the challenge; a queue failure can
  leave a pending challenge without a delivery job. Reconcile or add an outbox if this matters
  operationally.

---

## 9. Conventions

- ESM, TypeScript strict mode, Node 22 LTS.
- No comments unless they explain non-obvious intent.
- Never log plaintext OTPs, API keys or provider credentials.
- Every tenant-owned row carries `tenant_id`.
- Every API response uses the standard envelope and includes a request ID.
- Commit messages: `type(scope): summary` (e.g. `feat(otp): add challenge expiry`).
- Commit only at meaningful milestones; never commit secrets.
