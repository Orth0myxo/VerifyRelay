# ADR 0001: Modular Monolith with Replaceable Adapters

- Status: Accepted
- Date: 2026-11-28
- Task: TASK 00

## Context

The product must be reusable across customers, provider-agnostic and deployable by both the
operator and customers. The initial team is small and the development host is a lightweight
phone environment. Premature microservices would add operational cost without benefit.

## Decision

Build a **modular monolith** packaged as one container image with two entrypoints (`api`,
`worker`). Modules communicate through explicit internal interfaces:

- OTP engine depends on storage interfaces, not PostgreSQL.
- Delivery orchestration depends on provider interfaces, not Termii/Africa's Talking.
- API depends on service interfaces, not concrete implementations.

No network hop between modules initially. Boundaries are enforced by directory structure,
typed interfaces and dependency direction (business modules never import infrastructure
implementations directly except at composition roots).

## Consequences

Positive:

- Simple deployment and local reasoning.
- One codebase, one test suite, one build.
- Clear seams for later extraction into services.

Negative:

- Must actively prevent boundary erosion (e.g. importing SQL into the OTP module).
- Scaling is per-image, not per-module, until extraction.

## Alternatives considered

- Microservices from day one: rejected — operational overhead, low RAM host, no proven
  load requirement.
- Single unstructured service: rejected — violates provider/database independence.
