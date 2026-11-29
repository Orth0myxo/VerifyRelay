export interface DeliveryQueueJob {
  deliveryId: string;
  attempt: number;
  payload: string;
}

export interface EnqueueDeliveryOptions {
  delaySeconds?: number;
}

export interface DeadLetterEntry {
  job: DeliveryQueueJob;
  reason: string;
  at: Date;
}

export interface DeliveryQueue {
  enqueue(job: DeliveryQueueJob, options?: EnqueueDeliveryOptions): Promise<void>;
  deadLetter(job: DeliveryQueueJob, reason: string): Promise<void>;
}
