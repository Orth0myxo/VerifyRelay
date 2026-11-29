import type { DatabaseHandle } from '../../connection.js';
import type { MaintenanceStore } from '../../interfaces/maintenance-store.js';

export class PostgresMaintenanceStore implements MaintenanceStore {
  constructor(private readonly handle: DatabaseHandle) {}

  async listDueWebhookTenants(now: Date, limit: number): Promise<string[]> {
    const rows = await this.handle.sql<{ tenant_id: string }[]>`
      SELECT tenant_id FROM app_due_webhook_tenants(${now.toISOString()}, ${limit})
    `;
    return rows.map((row) => row.tenant_id);
  }

  async requeueStaleWebhookDeliveries(staleBefore: Date, at: Date): Promise<number> {
    const [row] = await this.handle.sql<{ count: number }[]>`
      SELECT app_requeue_stale_webhook_deliveries(${staleBefore.toISOString()}, ${at.toISOString()}) AS count
    `;
    return row?.count ?? 0;
  }

  async deleteTerminalChallengesBefore(before: Date, batchSize: number): Promise<number> {
    const [row] = await this.handle.sql<{ count: number }[]>`
      SELECT app_delete_terminal_challenges(${before.toISOString()}, ${batchSize}) AS count
    `;
    return row?.count ?? 0;
  }

  async deleteTerminalDeliveriesBefore(before: Date, batchSize: number): Promise<number> {
    const [row] = await this.handle.sql<{ count: number }[]>`
      SELECT app_delete_terminal_deliveries(${before.toISOString()}, ${batchSize}) AS count
    `;
    return row?.count ?? 0;
  }

  async deleteWebhookDeliveriesBefore(before: Date, batchSize: number): Promise<number> {
    const [row] = await this.handle.sql<{ count: number }[]>`
      SELECT app_delete_webhook_deliveries(${before.toISOString()}, ${batchSize}) AS count
    `;
    return row?.count ?? 0;
  }

  async deleteTelegramLinkTokensBefore(before: Date, batchSize: number): Promise<number> {
    const [row] = await this.handle.sql<{ count: number }[]>`
      SELECT app_delete_telegram_link_tokens(${before.toISOString()}, ${batchSize}) AS count
    `;
    return row?.count ?? 0;
  }
}
