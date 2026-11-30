export interface ReplayGuard {
  checkAndRemember(key: string, expiresAt: Date, now: Date): Promise<boolean>;
  forget(key: string): Promise<void>;
}

export class InMemoryReplayGuard implements ReplayGuard {
  private readonly entries = new Map<string, number>();
  private readonly maxEntries: number;

  constructor(maxEntries = 10_000) {
    this.maxEntries = Math.max(1, maxEntries);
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

    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) {
        break;
      }
      this.entries.delete(oldest);
    }

    this.entries.set(key, expiresAt.getTime());
    return false;
  }

  async forget(key: string): Promise<void> {
    this.entries.delete(key);
  }
}
