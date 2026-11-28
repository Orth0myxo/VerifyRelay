# ADR 0002: OTP Hashing and Challenge Identifiers

- Status: Accepted
- Date: 2026-11-28
- Task: TASK 00

## Context

OTPs are short (default six digits), so a plain fast hash (SHA-256 of the code alone) is
trivially brute-forced offline if the database leaks. Codes must never be stored or logged
in plaintext. Challenges need identifiers that cannot be guessed or enumerated.

## Decision

- Generate OTPs with `crypto.randomInt` over a cryptographically secure source, fixed
  length, default six digits, no sequential or time-derived patterns.
- Store only `HMAC-SHA256(pepper, "${challengeId}:${code}")`.
- The pepper is supplied via environment/secrets manager and is **never** stored in the
  database. Rotating the pepper invalidates outstanding challenges (documented behavior).
- Verify with `crypto.timingSafeEqual` over the computed HMAC.
- Use a 128-bit opaque random challenge ID (hex/base32), not a UUIDv7 timestamp and not a
  sequential integer.
- Compute `expiresAt` at generation time. Delivery delays never extend validity.
- On successful verification, mark the challenge used/invalidated atomically so it cannot
  be replayed.

## Consequences

Positive:

- Database leak alone does not reveal codes without the external pepper.
- Constant-time comparison avoids timing oracles.
- Opaque IDs prevent enumeration.

Negative:

- Pepper loss invalidates live challenges; must be backed up with the deployment.
- HMAC is not memory-hard, but the keyed secret plus short expiry and attempt limits make
  offline recovery impractical without the pepper.

## Alternatives considered

- bcrypt/argon2: strong but adds CPU cost and per-verification latency; the keyed HMAC with
  external pepper meets the threat model for short-lived codes.
- Plain SHA-256: rejected — offline brute force is trivial.
- UUIDv7 challenge IDs: rejected — leaks creation time and ordering.
