import type {
  DeadLetterEntry,
  DeliveryQueue,
  DeliveryQueueJob,
  EnqueueDeliveryOptions,
} from '../../../modules/delivery/queue.js';

interface ScheduledJob {
  job: DeliveryQueueJob;
  availableAtMs: number;
}

function jobKey(job: DeliveryQueueJob): string {
  return `${job.deliveryId}:${job.attempt}`;
}

export class InMemoryDeliveryQueue implements DeliveryQueue {
  private readonly scheduled = new Map<string, ScheduledJob>();
  private readonly deadLetters: DeadLetterEntry[] = [];
  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  async enqueue(job: DeliveryQueueJob, options: EnqueueDeliveryOptions = {}): Promise<void> {
    this.scheduled.set(jobKey(job), {
      job: { ...job },
      availableAtMs: this.now().getTime() + (options.delaySeconds ?? 0) * 1000,
    });
  }

  async deadLetter(job: DeliveryQueueJob, reason: string): Promise<void> {
    this.deadLetters.push({ job: { ...job }, reason, at: this.now() });
  }

  dequeue(now: Date = this.now()): DeliveryQueueJob | null {
    for (const [key, entry] of this.scheduled) {
      if (entry.availableAtMs <= now.getTime()) {
        this.scheduled.delete(key);
        return { ...entry.job };
      }
    }

    return null;
  }

  pending(now: Date = this.now()): DeliveryQueueJob[] {
    return [...this.scheduled.values()]
      .filter((entry) => entry.availableAtMs <= now.getTime())
      .map((entry) => ({ ...entry.job }));
  }

  get size(): number {
    return this.scheduled.size;
  }

  get deadLetterEntries(): DeadLetterEntry[] {
    return this.deadLetters.map((entry) => ({ ...entry, job: { ...entry.job } }));
  }

  clear(): void {
    this.scheduled.clear();
    this.deadLetters.length = 0;
  }
}
