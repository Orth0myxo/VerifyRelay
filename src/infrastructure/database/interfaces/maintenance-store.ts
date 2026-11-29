export interface MaintenanceStore {
  listDueWebhookTenants(now: Date, limit: number): Promise<string[]>;
  requeueStaleWebhookDeliveries(staleBefore: Date, at: Date): Promise<number>;
  deleteTerminalChallengesBefore(before: Date, batchSize: number): Promise<number>;
  deleteTerminalDeliveriesBefore(before: Date, batchSize: number): Promise<number>;
  deleteWebhookDeliveriesBefore(before: Date, batchSize: number): Promise<number>;
  deleteTelegramLinkTokensBefore(before: Date, batchSize: number): Promise<number>;
}
