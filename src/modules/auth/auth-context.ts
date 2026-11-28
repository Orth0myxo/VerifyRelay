import type { ApiScope } from './types.js';

export interface AuthContext {
  tenantId: string;
  apiKeyId: string;
  scopes: ApiScope[];
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}
