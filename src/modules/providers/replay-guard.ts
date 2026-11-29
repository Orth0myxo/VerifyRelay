export interface ReplayGuard {
  checkAndRemember(key: string, expiresAt: Date, now: Date): Promise<boolean>;
}

export class InMemoryReplayGuard implements ReplayGuard {
  private readonly entries = new Map<string, number>();
  private readonly maxEntries: number;

  constructor(maxEntries = 10_000) {
    this.maxEntries = maxEntries;
  }

  async checkAndRemember(key: string, expiresAt: Date, now: Date): Promise<boolean> {
    const nowMs = now.getTime();
    const existing = this.entries.get(key);

    if (existing !== undefined && existing > nowMs) {
      return true;
    }

    if (this.entries.size >= this.maxEntries) {
      for (const [entryKey, expiry] of this.entries) {
        if (expiry <= nowMs) {
          this.entries.delete(entryKey);
        }
      }
    }

    this.entries.set(key, expiresAt.getTime());
    return false;
  }
}
