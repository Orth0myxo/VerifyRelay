# ADR 0010: Handwritten SQL Migrations and RLS Session Context

- Status: Accepted
- Date: 2026-11-28
- Task: TASK 02

## Context

The stack specifies Drizzle ORM and PostgreSQL. The development host is a lightweight phone
environment where dependency weight matters. Tenant isolation requires explicit RLS
policies that are easier to review as SQL than as generated output. Authentication must
resolve a tenant from an API key before a tenant context exists.

## Decision

- Keep the Drizzle schema in `src/infrastructure/database/schema.ts` for type-safe queries.
- Write migrations as plain SQL in `migrations/` and apply them with a small runner that
  records a SHA-256 checksum per file.
- Do **not** add `drizzle-kit`; schema and SQL are kept in sync manually.
- Enable RLS on every tenant-owned table. Policies read `app.tenant_id`; `api_keys` also has
  a SELECT policy keyed on `app.api_key_id` so the auth lookup can run before a tenant is
  known.
- Set these values with transaction-local `set_config(..., true)` via `withTenant()` and
  `withApiKeyLookup()`.
- Runtime connects as a non-owner role; migrations run as the owner.

## Consequences

Positive:

- RLS is explicit, reviewable and testable as SQL.
- No extra build tool or generated migration drift.
- The auth lookup works without a privileged bypass role.

Negative:

- Schema and SQL can drift; reviews must check both.
- The runtime role must be provisioned correctly, or RLS is bypassed by ownership.
- Checksums prevent editing applied migrations, so changes require new files.

## Alternatives considered

- `drizzle-kit` generated migrations: rejected — heavier toolchain and less control over RLS
  policy SQL.
- Application-only isolation: rejected — single point of failure (see ADR 0003).
- A `BYPASSRLS` auth role: rejected — broad privilege for a narrow lookup.
