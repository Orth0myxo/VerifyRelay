import type { MaintenanceStore } from '../../infrastructure/database/interfaces/maintenance-store.js';

export interface RetentionPolicy {
  challengeDays: number;
  deliveryDays: number;
  webhookDeliveryDays: number;
  telegramTokenGraceHours: number;
  batchSize: number;
  maxBatches: number;
}

export const DEFAULT_RETENTION_POLICY: RetentionPolicy = {
  challengeDays: 30,
  deliveryDays: 90,
  webhookDeliveryDays: 30,
  telegramTokenGraceHours: 24,
  batchSize: 500,
  maxBatches: 20,
};

export interface RetentionResult {
  challenges: number;
  deliveries: number;
  webhookDeliveries: number;
  telegramTokens: number;
  requeuedWebhookDeliveries: number;
}

export class RetentionService {
  private readonly store: MaintenanceStore;
  private readonly policy: RetentionPolicy;
  private readonly now: () => Date;

  constructor(options: {
    store: MaintenanceStore;
    policy?: Partial<RetentionPolicy>;
    now?: () => Date;
  }) {
    this.store = options.store;
    this.policy = { ...DEFAULT_RETENTION_POLICY, ...options.policy };
    this.now = options.now ?? (() => new Date());
  }

  async run(): Promise<RetentionResult> {
    const now = this.now();
    const result: RetentionResult = {
      challenges: 0,
      deliveries: 0,
      webhookDeliveries: 0,
      telegramTokens: 0,
      requeuedWebhookDeliveries: await this.store.requeueStaleWebhookDeliveries(
        new Date(now.getTime() - 10 * 60 * 1000),
        now,
      ),
    };

    result.challenges = await this.drain(
      this.daysAgo(now, this.policy.challengeDays),
      (before, batch) => this.store.deleteTerminalChallengesBefore(before, batch),
    );
    result.deliveries = await this.drain(
      this.daysAgo(now, this.policy.deliveryDays),
      (before, batch) => this.store.deleteTerminalDeliveriesBefore(before, batch),
    );
    result.webhookDeliveries = await this.drain(
      this.daysAgo(now, this.policy.webhookDeliveryDays),
      (before, batch) => this.store.deleteWebhookDeliveriesBefore(before, batch),
    );
    result.telegramTokens = await this.drain(
      new Date(now.getTime() - this.policy.telegramTokenGraceHours * 60 * 60 * 1000),
      (before, batch) => this.store.deleteTelegramLinkTokensBefore(before, batch),
    );

    return result;
  }

  private daysAgo(now: Date, days: number): Date {
    return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  }

  private async drain(
    before: Date,
    remove: (before: Date, batchSize: number) => Promise<number>,
  ): Promise<number> {
    let total = 0;
    for (let index = 0; index < this.policy.maxBatches; index += 1) {
      const deleted = await remove(before, this.policy.batchSize);
      total += deleted;
      if (deleted < this.policy.batchSize) {
        break;
      }
    }
    return total;
  }
}
