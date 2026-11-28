# ADR 0006: Deployment, Docker and CI Validation

- Status: Accepted
- Date: 2026-11-28
- Task: TASK 00

## Context

The service must be deployable by customers and the operator. The primary development host
is a lightweight Android/proot environment without Docker. Installing Docker locally would
burden the phone and is not a viable requirement.

## Decision

- Package one multi-stage container image with two entrypoints: `api` and `worker`.
- Provide `docker-compose.yml` for local/self-hosted orchestration: `api`, `worker`,
  `redis`, and an optional `postgres` profile.
- Dockerfile and Compose are authored in TASK 09.
- **Container build and runtime validation run in GitHub Actions**, introduced no later
  than TASK 10. Local Docker installation is explicitly **not** a development dependency.
- Health checks: `/v1/health` (liveness) and `/v1/ready` (readiness, including dependency
  checks once services exist).
- Support both deployment models: customer-managed and operator-managed.

## Consequences

Positive:

- Keeps the phone environment light and fast.
- CI provides reproducible container validation.
- Same image supports both deployment models.

Negative:

- Docker changes cannot be verified locally; CI feedback is required.
- Compose syntax and runtime issues may surface only in CI.

## Alternatives considered

- Install Docker locally: rejected — heavy, unsupported under proot, violates the
  lightweight constraint.
- Skip containers entirely: rejected — deployment portability is a core requirement.
