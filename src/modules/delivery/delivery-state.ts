import type { DeliveryState } from './types.js';

export const DELIVERY_STATES: readonly DeliveryState[] = [
  'queued',
  'processing',
  'accepted',
  'sent',
  'delivered',
  'failed',
  'expired',
  'unknown',
];

const TRANSITIONS: Record<DeliveryState, readonly DeliveryState[]> = {
  queued: ['processing', 'failed', 'expired'],
  processing: ['accepted', 'failed', 'expired', 'unknown', 'queued'],
  accepted: ['sent', 'delivered', 'failed', 'unknown'],
  sent: ['delivered', 'failed', 'unknown'],
  delivered: [],
  failed: [],
  expired: [],
  unknown: ['accepted', 'sent', 'delivered', 'failed'],
};

export function canTransition(from: DeliveryState, to: DeliveryState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isTerminalDeliveryState(state: DeliveryState): boolean {
  return state === 'delivered' || state === 'failed' || state === 'expired';
}
