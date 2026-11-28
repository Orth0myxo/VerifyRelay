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
| GitHub     | Local git only until a remote + credentials are provided            |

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

---

## 4. Task tracker

| Task    | Description                      | Status   | Notes                        |
| ------- | -------------------------------- | -------- | ---------------------------- |
| TASK 00 | Architecture and specification   | Complete | Docs + ADRs written          |
| TASK 01 | Project foundation               | Complete | 19 tests; health verified    |
| TASK 02 | Database and tenant foundation   | Complete | 59 tests; PG runtime pending |
| TASK 03 | Core OTP engine                  | Pending  |                              |
| TASK 04 | Queue and delivery orchestration | Pending  | Needs Redis (deferred)       |
| TASK 05 | SMS provider integrations        | Pending  |                              |
| TASK 06 | Telegram integration             | Pending  |                              |
| TASK 07 | External database integration    | Pending  |                              |
| TASK 08 | Security and monitoring          | Pending  |                              |
| TASK 09 | Docker and deployment            | Pending  |                              |
| TASK 10 | Integration documentation        | Pending  | CI container validation      |
| TASK 11 | Final testing and audit          | Pending  |                              |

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

---

## 6. Next task

### TASK 03 — Core OTP engine

- Secure OTP generation and keyed HMAC hashing (pepper outside the database).
- Challenge store interface with Postgres and in-memory adapters.
- Expiration, verification, attempt limits, invalidation and resend policy.
- Rate limiting behind an interface (in-memory for unit tests; Redis-backed in TASK 04).
- Unit tests for the full generate/verify lifecycle.

---

## 7. Next steps

1. Start TASK 03 interface-first (no PostgreSQL or Redis required for unit tests).
2. Provide PostgreSQL (local install or connection URL) to run `npm run db:migrate` and
   integration tests.
3. Provide Redis before TASK 04.
4. Keep `Implementation.md` updated after every task.

---

## 8. Known limitations and deviations

- Docker is not installed on the development host. Dockerfile/Compose will be authored in
  TASK 09 and validated in GitHub Actions from TASK 10.
- Integration tests are deferred until PG/Redis are supplied; unit tests are mandatory.
- No GitHub remote configured yet; commits are local until credentials are provided.
- Real SMS testing is budget-capped (₦5,000) and must not be treated as proof of delivery
  unless provider delivery receipts are recorded.
- npm's optional-dependency bug omitted `@rollup/rollup-linux-arm64-gnu` and
  `@esbuild/linux-arm64`. They were installed explicitly at the locked versions. If a clean
  install omits them again, install those exact versions.
- Vitest `testTimeout`/`hookTimeout` are 20s because the first cold-start test can exceed 5s
  on this host; steady-state tests run in ~20ms.
- Fastify 5 requires an existing Pino instance via `loggerInstance`, not `logger`. The app
  factory casts the result to the default `FastifyInstance` type to keep the public type
  stable.
- Do not pipe npm output to `tail` in this shell; the stream stays open and the command
  hangs. Run scripts directly.
- TASK 02 Postgres adapters and migrations are typechecked and statically tested but have
  not been executed against a live PostgreSQL instance. Run `npm run db:migrate` once a
  database is available.
- Migrations are handwritten SQL with a checksum runner; `drizzle-kit` is intentionally not
  a dependency. Keep `schema.ts` and `migrations/*.sql` in sync manually.
- RLS assumes the runtime connects as a non-owner role. Table owners bypass RLS; run
  migrations as the owner and use a separate non-owner role at runtime.
- The `api_keys_lookup` RLS policy relies on `app.api_key_id` being set per transaction;
  `withApiKeyLookup` does this before the auth query.

---

## 9. Conventions

- ESM, TypeScript strict mode, Node 22 LTS.
- No comments unless they explain non-obvious intent.
- Never log plaintext OTPs, API keys or provider credentials.
- Every tenant-owned row carries `tenant_id`.
- Every API response uses the standard envelope and includes a request ID.
- Commit messages: `type(scope): summary` (e.g. `feat(otp): add challenge expiry`).
- Commit only at meaningful milestones; never commit secrets.
