import type { MaintenanceStore } from '../../interfaces/maintenance-store.js';

export class InMemoryMaintenanceStore implements MaintenanceStore {
  async listDueWebhookTenants(): Promise<string[]> {
    return [];
  }

  async requeueStaleWebhookDeliveries(): Promise<number> {
    return 0;
  }

  async deleteTerminalChallengesBefore(): Promise<number> {
    return 0;
  }

  async deleteTerminalDeliveriesBefore(): Promise<number> {
    return 0;
  }

  async deleteWebhookDeliveriesBefore(): Promise<number> {
    return 0;
  }

  async deleteTelegramLinkTokensBefore(): Promise<number> {
    return 0;
  }
}
