import type { OtpChannel } from '../otp/types.js';
import type { DeliveryRecord, DeliveryState } from './types.js';

export type DeliveryEventState = Exclude<DeliveryState, 'processing'>;

export type DeliveryEventType = `otp.delivery.${DeliveryEventState}`;

export interface DeliveryEvent {
  tenantId: string;
  deliveryId: string;
  challengeId: string;
  channel: OtpChannel;
  provider: string;
  state: DeliveryEventState;
  type: DeliveryEventType;
  key: string;
  attempt: number;
  failureCode: string | null;
  occurredAt: Date;
}

export interface DeliveryEventPublisher {
  publish(event: DeliveryEvent): Promise<void>;
}

export type DeliveryEventErrorHandler = (error: unknown, event: DeliveryEvent) => void;

export function isDeliveryEventState(state: DeliveryState): state is DeliveryEventState {
  return state !== 'processing';
}

export function deliveryEventType(state: DeliveryEventState): DeliveryEventType {
  return `otp.delivery.${state}`;
}

export function deliveryEventKey(deliveryId: string, state: DeliveryEventState): string {
  return `delivery:${deliveryId}:${state}`;
}

export function deliveryEventFromRecord(record: DeliveryRecord): DeliveryEvent | null {
  if (!isDeliveryEventState(record.state)) {
    return null;
  }

  return {
    tenantId: record.tenantId,
    deliveryId: record.id,
    challengeId: record.challengeId,
    channel: record.channel,
    provider: record.provider,
    state: record.state,
    type: deliveryEventType(record.state),
    key: deliveryEventKey(record.id, record.state),
    attempt: record.attempt,
    failureCode: record.failureCode,
    occurredAt: record.updatedAt,
  };
}

export async function publishDeliveryEvent(
  publisher: DeliveryEventPublisher | null | undefined,
  onError: DeliveryEventErrorHandler | undefined,
  record: DeliveryRecord | null,
): Promise<void> {
  if (!publisher || !record) {
    return;
  }

  const event = deliveryEventFromRecord(record);
  if (!event) {
    return;
  }

  try {
    await publisher.publish(event);
  } catch (error) {
    if (!onError) {
      throw error;
    }
    try {
      onError(error, event);
    } catch {
      // An observability hook must not break an already-durable transition.
    }
  }
}
