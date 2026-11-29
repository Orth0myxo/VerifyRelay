import type {
  Provider,
  ProviderSendRequest,
  ProviderSendResult,
  ProviderStatusResult,
  ProviderWebhookRequest,
  ValidatedProviderEvent,
} from '../../../src/modules/providers/types.js';

export class FakeProvider implements Provider {
  readonly name: string;
  readonly requests: ProviderSendRequest[] = [];
  private readonly results: ProviderSendResult[];

  constructor(name = 'fake', results: ProviderSendResult[] = []) {
    this.name = name;
    this.results = [...results];
  }

  async sendMessage(request: ProviderSendRequest): Promise<ProviderSendResult> {
    this.requests.push(request);
    return (
      this.results.shift() ?? {
        outcome: 'accepted',
        providerMessageId: `msg_${this.requests.length}`,
      }
    );
  }

  async getMessageStatus(): Promise<ProviderStatusResult> {
    return { status: 'unknown' };
  }

  async validateWebhook(_request: ProviderWebhookRequest): Promise<ValidatedProviderEvent | null> {
    return null;
  }

  normalizeResponse(): ProviderSendResult {
    return { outcome: 'unknown', code: 'unused', message: 'unused' };
  }
}
