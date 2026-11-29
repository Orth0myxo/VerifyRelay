import { Worker } from 'bullmq';
import type { ConnectionOptions, Job } from 'bullmq';
import type { DeliveryService } from '../../../modules/delivery/delivery.service.js';
import type { DeliveryQueueJob } from '../../../modules/delivery/queue.js';

export interface BullMQDeliveryWorkerOptions {
  connection: ConnectionOptions;
  service: DeliveryService;
  queueName?: string;
  prefix?: string;
  concurrency?: number;
}

export function createBullMQDeliveryWorker(
  options: BullMQDeliveryWorkerOptions,
): Worker<DeliveryQueueJob> {
  return new Worker<DeliveryQueueJob>(
    options.queueName ?? 'otp-delivery',
    async (job: Job<DeliveryQueueJob>) => options.service.processJob(job.data),
    {
      connection: options.connection,
      prefix: options.prefix,
      concurrency: options.concurrency ?? 5,
    },
  );
}
