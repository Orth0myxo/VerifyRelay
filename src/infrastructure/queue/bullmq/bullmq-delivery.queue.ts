import { Queue } from 'bullmq';
import type { ConnectionOptions } from 'bullmq';
import type {
  DeliveryQueue,
  DeliveryQueueJob,
  EnqueueDeliveryOptions,
} from '../../../modules/delivery/queue.js';

export const DELIVERY_JOB_NAME = 'otp.delivery';
export const DELIVERY_DEAD_LETTER_JOB_NAME = 'otp.delivery.dead-letter';

export interface BullMQDeliveryQueueOptions {
  connection: ConnectionOptions;
  queueName?: string;
  prefix?: string;
}

function jobId(job: DeliveryQueueJob): string {
  return `${job.deliveryId}-${job.attempt}`;
}

export class BullMQDeliveryQueue implements DeliveryQueue {
  private readonly queue: Queue<DeliveryQueueJob>;
  private readonly deadLetterQueue: Queue<{ job: DeliveryQueueJob; reason: string }>;

  constructor(options: BullMQDeliveryQueueOptions) {
    const queueName = options.queueName ?? 'otp-delivery';

    this.queue = new Queue<DeliveryQueueJob>(queueName, {
      connection: options.connection,
      prefix: options.prefix,
    });

    this.deadLetterQueue = new Queue<{ job: DeliveryQueueJob; reason: string }>(
      `${queueName}-dead-letter`,
      {
        connection: options.connection,
        prefix: options.prefix,
      },
    );
  }

  async enqueue(job: DeliveryQueueJob, options: EnqueueDeliveryOptions = {}): Promise<void> {
    await this.queue.add(DELIVERY_JOB_NAME, job, {
      jobId: jobId(job),
      delay: (options.delaySeconds ?? 0) * 1000,
      attempts: 1,
      removeOnComplete: { age: 3600, count: 1000 },
      removeOnFail: false,
    });
  }

  async deadLetter(job: DeliveryQueueJob, reason: string): Promise<void> {
    await this.deadLetterQueue.add(
      DELIVERY_DEAD_LETTER_JOB_NAME,
      { job, reason },
      {
        jobId: `${jobId(job)}-dead`,
        removeOnComplete: false,
        removeOnFail: false,
      },
    );
  }

  async close(): Promise<void> {
    await Promise.all([this.queue.close(), this.deadLetterQueue.close()]);
  }
}
