export interface ProviderSelectionConfig {
  smsEnabled: boolean;
  primaryProvider: string | null;
  secondaryProvider: string | null;
  fallbackEnabled: boolean;
}

export function selectSmsProviderName(
  config: ProviderSelectionConfig,
  available: readonly string[],
  explicitProvider?: string | null,
): string | null {
  if (!config.smsEnabled) {
    return null;
  }

  const availableSet = new Set(available);

  if (explicitProvider) {
    return availableSet.has(explicitProvider) ? explicitProvider : null;
  }

  if (config.primaryProvider && availableSet.has(config.primaryProvider)) {
    return config.primaryProvider;
  }

  if (
    config.fallbackEnabled &&
    config.secondaryProvider &&
    availableSet.has(config.secondaryProvider)
  ) {
    return config.secondaryProvider;
  }

  return null;
}
