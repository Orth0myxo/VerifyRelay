# ADR 0007: Telegram Linking and Channel Fallback

- Status: Accepted
- Date: 2026-11-28
- Task: TASK 00

## Context

A Telegram bot cannot start a private conversation from a username. The reference incident
returned an error when attempting Telegram delivery, likely because no chat ID existed.
Usernames are not proof of ownership. Fallback must not silently change a user's chosen
channel or duplicate OTPs.

## Decision

- Delivery uses the Telegram **chat ID**, never a username.
- Linking flow: request token → short-lived single-use token → bot deep link
  (`https://t.me/<bot>?start=<token>`) → user presses Start → bot receives token →
  backend validates and stores chat ID against the customer account reference.
- Linking tokens expire (default 10 minutes), are single-use, and are rate limited.
- Telegram delivery is enabled only when the tenant has explicitly enabled it and a chat
  link exists.
- Fallback (e.g. SMS failure → Telegram) is opt-in per tenant, recorded per delivery
  attempt, and must not duplicate an already-accepted OTP.
- Blocked-bot and unavailable-chat errors are classified as permanent and surfaced.

## Consequences

Positive:

- Ownership is proven by an out-of-band action (starting the bot).
- No reliance on fragile usernames.
- Fallback is explicit and auditable.

Negative:

- Users must complete a linking step before Telegram OTPs are possible.
- Requires bot webhook (or polling in local dev) infrastructure.

## Alternatives considered

- Username-based delivery: rejected — unsupported by Telegram and insecure.
- Automatic channel switching: rejected — confusing and can duplicate messages.
