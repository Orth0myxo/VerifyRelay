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

| Item | Value |
| --- | --- |
| Host | Android/proot Ubuntu 26.04, arm64 |
| RAM | ~3.5 GB total, low headroom — keep the toolchain light |
| Node.js | v22.23.3 (LTS) |
| npm | 10.9.9 |
| git | 2.53.0 |
| PostgreSQL | Not installed (deferred) |
| Redis | Not installed (deferred) |
| Docker | Not installed; container validation via GitHub Actions from TASK 10 |
| GitHub | Local git only until a remote + credentials are provided |

**Constraint:** the phone environment must stay lightweight. Do not add local Docker,
Postgres or Redis as a development dependency. Integration tests run only when services
are supplied; container tests run in CI.

---

## 3. Locked decisions

See ADRs for rationale.

| Area | Decision | ADR |
| --- | --- | --- |
| Architecture | Modular monolith, one deployable image, replaceable adapters | 0001 |
| OTP storage | Keyed HMAC-SHA256 over `challengeId:code`, pepper outside DB | 0002 |
| Challenge ID | 128-bit opaque random identifier | 0002 |
| Tenant isolation | App-layer scoping + PostgreSQL RLS defense-in-depth | 0003 |
| Storage | Storage interfaces; Postgres adapter first; Mode A/B | 0004 |
| Providers | Common interface; idempotency; no auto-failover on timeout | 0005 |
| Deployment | Multi-stage image; api/worker entrypoints; CI container tests | 0006 |
| Telegram | Deep-link linking, single-use tokens, chat-ID delivery | 0007 |
| Testing | Unit first; integration deferred until services supplied | 0008 |
| Observability | Pino structured logs; OpenTelemetry in TASK 08 | 0009 |

---

## 4. Task tracker

| Task | Description | Status | Notes |
| --- | --- | --- | --- |
| TASK 00 | Architecture and specification | Complete | Docs + ADRs written |
| TASK 01 | Project foundation | In progress | See below |
| TASK 02 | Database and tenant foundation | Pending | Needs PG (deferred) |
| TASK 03 | Core OTP engine | Pending | |
| TASK 04 | Queue and delivery orchestration | Pending | Needs Redis (deferred) |
| TASK 05 | SMS provider integrations | Pending | |
| TASK 06 | Telegram integration | Pending | |
| TASK 07 | External database integration | Pending | |
| TASK 08 | Security and monitoring | Pending | |
| TASK 09 | Docker and deployment | Pending | |
| TASK 10 | Integration documentation | Pending | CI container validation |
| TASK 11 | Final testing and audit | Pending | |

---

## 5. Completed work

### TASK 00 — Architecture and specification

- Captured product requirements, scope and non-goals.
- Locked the technology stack.
- Wrote architecture overview and module boundaries.
- Wrote ADRs 0001–0009.
- Established the testing strategy and environment constraints.

---

## 6. In progress

### TASK 01 — Project foundation

Planned deliverables:

- `package.json`, `tsconfig.json`, npm scripts.
- ESLint flat config + Prettier.
- Zod-validated environment configuration.
- Shared error model and consistent API response envelope.
- Pino structured logging with secret redaction.
- Fastify app factory (`createApp`) and server entrypoint.
- `/v1/health` and `/v1/ready` endpoints.
- Vitest configuration and foundational tests.
- `.env.example`, `AGENTS.md`.

Completion criteria: `npm run build`, `npm run lint`, `npm run typecheck` and
`npm test` pass; the app starts and health endpoints respond.

---

## 7. Next steps

1. Finish TASK 01 and commit.
2. Before TASK 02, obtain PostgreSQL (local or provided URL) to run migrations and
   integration tests. Until then, implement storage interfaces and unit tests only.
3. Before TASK 04, obtain Redis.
4. Keep `Implementation.md` updated after every task.

---

## 8. Known limitations and deviations

- Docker is not installed on the development host. Dockerfile/Compose will be authored in
  TASK 09 and validated in GitHub Actions from TASK 10.
- Integration tests are deferred until PG/Redis are supplied; unit tests are mandatory.
- No GitHub remote configured yet; commits are local until credentials are provided.
- Real SMS testing is budget-capped (₦5,000) and must not be treated as proof of delivery
  unless provider delivery receipts are recorded.

---

## 9. Conventions

- ESM, TypeScript strict mode, Node 22 LTS.
- No comments unless they explain non-obvious intent.
- Never log plaintext OTPs, API keys or provider credentials.
- Every tenant-owned row carries `tenant_id`.
- Every API response uses the standard envelope and includes a request ID.
- Commit messages: `type(scope): summary` (e.g. `feat(otp): add challenge expiry`).
- Commit only at meaningful milestones; never commit secrets.
