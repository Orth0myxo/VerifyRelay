import { describe, expect, it } from 'vitest';
import { InMemoryDeliveryQueue } from '../../../../src/infrastructure/queue/in-memory/in-memory-delivery.queue.js';
import type { DeliveryQueueJob } from '../../../../src/modules/delivery/queue.js';

const START = new Date('2026-01-01T00:00:00.000Z');

function job(attempt = 1): DeliveryQueueJob {
  return { deliveryId: 'dlv_1', attempt, payload: `payload-${attempt}` };
}

describe('InMemoryDeliveryQueue', () => {
  it('holds delayed jobs until they are due', async () => {
    const queue = new InMemoryDeliveryQueue(() => START);

    await queue.enqueue(job(), { delaySeconds: 30 });

    expect(queue.size).toBe(1);
    expect(queue.pending()).toHaveLength(0);
    expect(queue.dequeue()).toBeNull();

    expect(queue.dequeue(new Date(START.getTime() + 30_000))).toEqual(job());
    expect(queue.size).toBe(0);
  });

  it('deduplicates by delivery and attempt', async () => {
    const queue = new InMemoryDeliveryQueue(() => START);

    await queue.enqueue(job());
    await queue.enqueue({ ...job(), payload: 'updated' });

    expect(queue.size).toBe(1);
    expect(queue.dequeue()).toEqual({ ...job(), payload: 'updated' });
  });

  it('keeps separate attempts as separate jobs', async () => {
    const queue = new InMemoryDeliveryQueue(() => START);

    await queue.enqueue(job(1));
    await queue.enqueue(job(2));

    expect(queue.size).toBe(2);
    expect(queue.pending().map((entry) => entry.attempt)).toEqual([1, 2]);
  });

  it('records dead letters', async () => {
    const queue = new InMemoryDeliveryQueue(() => START);

    await queue.deadLetter(job(), 'permanent_error');

    expect(queue.deadLetterEntries).toHaveLength(1);
    expect(queue.deadLetterEntries[0]).toMatchObject({
      job: job(),
      reason: 'permanent_error',
      at: START,
    });
  });
});
