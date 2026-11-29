import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { badRequest } from '../../shared/errors/index.js';

export type WebhookHostResolver = (hostname: string) => Promise<string[]>;

export interface WebhookUrlValidationOptions {
  allowInsecure?: boolean;
  allowedHosts?: readonly string[];
  resolver?: WebhookHostResolver;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'instance-data',
]);

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal'];

function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];

  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 192 && b === 0) {
    return true;
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return true;
  }
  return a >= 224;
}

function isPrivateIpv6(address: string): boolean {
  const value = address.toLowerCase();

  if (value === '::' || value === '::1') {
    return true;
  }
  if (value.startsWith('fc') || value.startsWith('fd')) {
    return true;
  }
  if (/^fe[89ab]/.test(value)) {
    return true;
  }
  if (value.startsWith('ff')) {
    return true;
  }
  if (value.startsWith('::ffff:')) {
    return isPrivateIpv4(value.slice('::ffff:'.length));
  }
  if (value.startsWith('2001:db8')) {
    return true;
  }

  return false;
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return isPrivateIpv4(address);
  }
  if (family === 6) {
    return isPrivateIpv6(address.replace(/^\[|\]$/g, ''));
  }
  return true;
}

function hostAllowed(hostname: string, allowedHosts: readonly string[]): boolean {
  if (allowedHosts.length === 0) {
    return true;
  }
  return allowedHosts.some((allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`));
}

const defaultResolver: WebhookHostResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
};

export async function validateWebhookUrl(
  raw: string,
  options: WebhookUrlValidationOptions = {},
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw badRequest('Webhook URL is not a valid URL');
  }

  const allowInsecure = options.allowInsecure ?? false;
  if (url.protocol !== 'https:' && !(allowInsecure && url.protocol === 'http:')) {
    throw badRequest('Webhook URL must use HTTPS');
  }
  if (url.username || url.password) {
    throw badRequest('Webhook URL must not contain credentials');
  }

  const expectedPort = url.protocol === 'https:' ? '443' : '80';
  if (url.port && url.port !== expectedPort) {
    throw badRequest('Webhook URL must use the default port');
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname)) {
    throw badRequest('Webhook URL host is not allowed');
  }
  if (BLOCKED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    throw badRequest('Webhook URL host is not allowed');
  }
  if (!hostAllowed(hostname, options.allowedHosts ?? [])) {
    throw badRequest('Webhook URL host is not allowlisted');
  }

  if (isIP(hostname)) {
    if (isPrivateAddress(hostname)) {
      throw badRequest('Webhook URL must not target a private address');
    }
    return url;
  }

  let addresses: string[];
  try {
    addresses = await (options.resolver ?? defaultResolver)(hostname);
  } catch {
    throw badRequest('Webhook URL host could not be resolved');
  }

  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw badRequest('Webhook URL must not resolve to a private address');
  }

  return url;
}
