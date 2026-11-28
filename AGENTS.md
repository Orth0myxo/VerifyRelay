# AGENTS.md

Guidance for AI and human contributors working in this repository.

## Read order (mandatory)

1. The master product specification supplied by the product owner.
2. [Implementation.md](./Implementation.md) — authoritative continuation log.
3. [docs/architecture/overview.md](./docs/architecture/overview.md).
4. The ADRs in [docs/decisions](./docs/decisions).
5. `git log --oneline -10` and `git status` before changing anything.

## Workflow

- Work strictly in task order (TASK 00 → TASK 11). Do not start a task before the previous
  task's completion criteria are met and recorded in `Implementation.md`.
- Write tests alongside implementation.
- Update `Implementation.md` after every meaningful change: what was done, what remains,
  deviations and limitations.
- Commit at meaningful milestones with `type(scope): summary` messages.
- Never commit secrets, `.env` files or provider credentials. `.env.example` uses
  placeholders only.
- Do not revert or overwrite another agent's verified work. Build on it.

## Architecture guardrails

- Modular monolith; one image, two entrypoints (`api`, `worker`).
- Business modules depend on interfaces, never concrete adapters or SQL.
- The OTP engine never calls SMS/Telegram providers directly.
- Every tenant-owned row carries `tenant_id`; repository access is tenant-scoped; RLS is
  defense-in-depth.
- No automatic provider failover on ambiguous timeouts.
- Telegram delivery uses chat IDs obtained through the single-use linking flow.

## Security invariants

- Never log, return or persist plaintext OTPs.
- Store only keyed HMAC hashes; keep the pepper outside the database.
- Never expose API keys, provider credentials or webhook secrets in responses or logs.
- Enforce expiry and attempt limits at verification time; invalidate on success.
- Provider acceptance is not delivery.

## Environment constraints

- Primary dev host is a lightweight Android/proot Ubuntu environment (~3.5 GB RAM).
- PostgreSQL, Redis and Docker are not installed locally by default. Do not add them as a
  development prerequisite.
- Unit tests run locally. Integration tests run only when services are supplied.
- Container/Docker validation runs in GitHub Actions from TASK 10 onward.

## Commands

Commands are introduced in TASK 01. Expected scripts once available:

```bash
npm run dev          # start API in watch mode
npm run build        # compile to dist/
npm start            # run compiled server
npm run typecheck    # tsc --noEmit
npm run lint         # ESLint
npm run format:check # Prettier check
npm test             # Vitest
npm run db:migrate   # apply SQL migrations (requires DATABASE_URL)
```

## Definition of done

Follow the product specification's Definition of Done. Sandbox or simulated delivery must
never be presented as proof of real-world delivery.
