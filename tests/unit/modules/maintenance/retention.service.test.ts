import { describe, expect, it } from 'vitest';
import type { MaintenanceStore } from '../../../../src/infrastructure/database/interfaces/maintenance-store.js';
import { RetentionService } from '../../../../src/modules/maintenance/retention.service.js';

class FakeMaintenanceStore implements MaintenanceStore {
  readonly calls: string[] = [];
  readonly counts: number[];
  private readonly dueTenants: string[];

  constructor(counts: number[], dueTenants: string[] = []) {
    this.counts = [...counts];
    this.dueTenants = dueTenants;
  }

  async listDueWebhookTenants(): Promise<string[]> {
    return this.dueTenants;
  }

  async requeueStaleWebhookDeliveries(): Promise<number> {
    this.calls.push('requeue');
    return 2;
  }

  async deleteTerminalChallengesBefore(): Promise<number> {
    this.calls.push('challenges');
    return this.counts.shift() ?? 0;
  }

  async deleteTerminalDeliveriesBefore(): Promise<number> {
    this.calls.push('deliveries');
    return this.counts.shift() ?? 0;
  }

  async deleteWebhookDeliveriesBefore(): Promise<number> {
    this.calls.push('webhooks');
    return this.counts.shift() ?? 0;
  }

  async deleteTelegramLinkTokensBefore(): Promise<number> {
    this.calls.push('telegram');
    return this.counts.shift() ?? 0;
  }
}

describe('RetentionService', () => {
  it('requeues stale webhook leases and drains each retention category', async () => {
    const store = new FakeMaintenanceStore([2, 5, 1, 3]);
    const service = new RetentionService({
      store,
      policy: { batchSize: 1, maxBatches: 1 },
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    });

    const result = await service.run();

    expect(result).toEqual({
      requeuedWebhookDeliveries: 2,
      challenges: 2,
      deliveries: 5,
      webhookDeliveries: 1,
      telegramTokens: 3,
    });
    expect(store.calls).toEqual(['requeue', 'challenges', 'deliveries', 'webhooks', 'telegram']);
  });
});
