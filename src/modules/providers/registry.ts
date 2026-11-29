import type { Provider } from './types.js';

export class ProviderRegistry {
  private readonly providers = new Map<string, Provider>();

  constructor(providers: readonly Provider[] | Record<string, Provider> = []) {
    const list = Array.isArray(providers) ? providers : Object.values(providers);
    for (const provider of list) {
      this.providers.set(provider.name, provider);
    }
  }

  get(name: string): Provider | undefined {
    return this.providers.get(name);
  }

  has(name: string): boolean {
    return this.providers.has(name);
  }

  names(): string[] {
    return [...this.providers.keys()];
  }

  list(): Provider[] {
    return [...this.providers.values()];
  }
}
