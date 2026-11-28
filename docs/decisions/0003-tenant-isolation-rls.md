# ADR 0003: Tenant Isolation (Application Scoping + RLS)

- Status: Accepted
- Date: 2026-11-28
- Task: TASK 00

## Context

The service is multi-tenant. A single missing `WHERE tenant_id = ...` could expose another
customer's challenges or delivery records. Application-only isolation is fragile; database
isolation alone is easy to bypass if a connection is reused without setting context.

## Decision

Enforce isolation at **both** layers:

1. **Application layer.** Every tenant-owned table has `tenant_id`. Repositories require an
   explicit tenant context and always scope reads/writes. Business code cannot issue an
   unscoped query.
2. **Database layer.** PostgreSQL Row-Level Security policies on tenant-owned tables. The
   application sets `app.tenant_id` per transaction (`SET LOCAL`) from the authenticated
   tenant. Administrative/migration roles bypass RLS explicitly.

API keys map to exactly one tenant. Authentication resolves the tenant before any handler
runs. Cross-tenant lookups return the same not-found response as missing records.

## Consequences

Positive:

- Defense-in-depth: a scoping bug does not automatically leak data.
- Clear, testable invariant.

Negative:

- RLS adds policy maintenance and requires disciplined transaction context setting.
- Connection pooling must ensure `SET LOCAL` is transaction-scoped, not session-scoped.

## Alternatives considered

- Application-only scoping: rejected — single point of failure.
- Database-per-tenant: rejected for initial release — operational overhead; logical
  isolation with RLS is sufficient.
