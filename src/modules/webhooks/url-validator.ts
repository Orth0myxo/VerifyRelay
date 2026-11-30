import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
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

const BLOCKED_ADDRESSES = new BlockList();

for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED_ADDRESSES.addSubnet(address, prefix, 'ipv4');
}

for (const [address, prefix] of [
  ['::', 96],
  ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:2::', 48],
  ['2001:10::', 28],
  ['2001:20::', 28],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED_ADDRESSES.addSubnet(address, prefix, 'ipv6');
}

export function isPrivateAddress(address: string): boolean {
  const normalized = address
    .replace(/^\[|\]$/g, '')
    .split('%')[0]
    ?.toLowerCase();

  if (!normalized) {
    return true;
  }

  const family = isIP(normalized);
  if (family === 4) {
    return BLOCKED_ADDRESSES.check(normalized, 'ipv4');
  }
  if (family === 6) {
    return BLOCKED_ADDRESSES.check(normalized, 'ipv6');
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
