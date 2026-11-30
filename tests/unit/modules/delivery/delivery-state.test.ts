import { describe, expect, it } from 'vitest';
import {
  canTransition,
  isTerminalDeliveryState,
} from '../../../../src/modules/delivery/delivery-state.js';
import { deliveryIdempotencyKey } from '../../../../src/modules/delivery/idempotency.js';

describe('delivery state machine', () => {
  it('allows the documented forward transitions', () => {
    expect(canTransition('queued', 'processing')).toBe(true);
    expect(canTransition('processing', 'accepted')).toBe(true);
    expect(canTransition('accepted', 'sent')).toBe(true);
    expect(canTransition('accepted', 'delivered')).toBe(true);
    expect(canTransition('sent', 'delivered')).toBe(true);
    expect(canTransition('processing', 'queued')).toBe(true);
    expect(canTransition('processing', 'unknown')).toBe(true);
    expect(canTransition('unknown', 'accepted')).toBe(true);
    expect(canTransition('unknown', 'sent')).toBe(true);
    expect(canTransition('unknown', 'delivered')).toBe(true);
    expect(canTransition('unknown', 'failed')).toBe(true);
  });

  it('rejects skipped or backwards transitions', () => {
    expect(canTransition('queued', 'accepted')).toBe(false);
    expect(canTransition('queued', 'delivered')).toBe(false);
    expect(canTransition('accepted', 'processing')).toBe(false);
    expect(canTransition('delivered', 'failed')).toBe(false);
    expect(canTransition('expired', 'queued')).toBe(false);
    expect(canTransition('delivered', 'unknown')).toBe(false);
  });

  it('marks delivered, failed and expired as terminal', () => {
    expect(isTerminalDeliveryState('delivered')).toBe(true);
    expect(isTerminalDeliveryState('failed')).toBe(true);
    expect(isTerminalDeliveryState('expired')).toBe(true);
    expect(isTerminalDeliveryState('unknown')).toBe(false);
    expect(isTerminalDeliveryState('queued')).toBe(false);
  });
});

describe('deliveryIdempotencyKey', () => {
  it('is stable per challenge version and changes on resend', () => {
    expect(deliveryIdempotencyKey('ch_1', 1)).toBe('otp:ch_1:v1');
    expect(deliveryIdempotencyKey('ch_1', 1)).toBe(deliveryIdempotencyKey('ch_1', 1));
    expect(deliveryIdempotencyKey('ch_1', 2)).not.toBe(deliveryIdempotencyKey('ch_1', 1));
  });
});
