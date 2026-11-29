import { describe, expect, it } from 'vitest';
import { InMemoryReplayGuard } from '../../../../src/modules/providers/replay-guard.js';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const LATER = new Date('2026-01-01T01:00:00.000Z');
const BEFORE = new Date(LATER.getTime() - 1);
const AFTER = new Date(LATER.getTime() + 1);

describe('InMemoryReplayGuard', () => {
  it('accepts a key once and rejects duplicates until it expires', async () => {
    const guard = new InMemoryReplayGuard();

    await expect(guard.checkAndRemember('event-1', LATER, NOW)).resolves.toBe(false);
    await expect(guard.checkAndRemember('event-1', LATER, BEFORE)).resolves.toBe(true);
    await expect(guard.checkAndRemember('event-1', LATER, LATER)).resolves.toBe(false);
    await expect(guard.checkAndRemember('event-1', LATER, AFTER)).resolves.toBe(false);
  });

  it('accepts a new key after the previous entry expires', async () => {
    const guard = new InMemoryReplayGuard();

    await guard.checkAndRemember('event-1', NOW, NOW);
    await expect(guard.checkAndRemember('event-1', LATER, LATER)).resolves.toBe(false);
  });

  it('keeps independent state per guard instance', async () => {
    const first = new InMemoryReplayGuard();
    const second = new InMemoryReplayGuard();

    await expect(first.checkAndRemember('event-1', LATER, NOW)).resolves.toBe(false);
    await expect(second.checkAndRemember('event-1', LATER, NOW)).resolves.toBe(false);
    await expect(first.checkAndRemember('event-1', LATER, NOW)).resolves.toBe(true);
  });
});
