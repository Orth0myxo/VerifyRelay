import type {
  HttpClient,
  HttpRequest,
  HttpResponse,
} from '../../src/infrastructure/http/http-client.js';

export class FakeHttpClient implements HttpClient {
  readonly requests: HttpRequest[] = [];
  readonly responses: Array<HttpResponse | Error> = [];

  constructor(...responses: Array<HttpResponse | Error>) {
    this.responses.push(...responses);
  }

  async request(input: HttpRequest): Promise<HttpResponse> {
    this.requests.push(input);
    const next = this.responses.shift();
    if (next instanceof Error) {
      throw next;
    }
    return next ?? { status: 200, headers: {}, body: '{}' };
  }
}

export function jsonResponse(status: number, body: unknown): HttpResponse {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export function textResponse(status: number, body: string): HttpResponse {
  return { status, headers: { 'content-type': 'text/plain' }, body };
}
