import type { LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';
import type { Agent } from 'undici';
import {
  ALLOWED_PRIVATE_NETWORKS_ENV,
  parseAllowedPrivateNetworks,
} from './allowed-private-networks';

/** Loopback, private, link-local (incl. cloud metadata), CGNAT, multicast and other non-public ranges. */
const NON_PUBLIC_RANGES: Array<[address: string, prefix: number, family: 'ipv4' | 'ipv6']> = [
  ['0.0.0.0', 8, 'ipv4'],
  ['10.0.0.0', 8, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'],
  ['127.0.0.0', 8, 'ipv4'],
  ['169.254.0.0', 16, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.0.0.0', 24, 'ipv4'],
  ['192.0.2.0', 24, 'ipv4'],
  ['192.88.99.0', 24, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  ['198.18.0.0', 15, 'ipv4'],
  ['198.51.100.0', 24, 'ipv4'],
  ['203.0.113.0', 24, 'ipv4'],
  ['224.0.0.0', 4, 'ipv4'],
  ['240.0.0.0', 4, 'ipv4'],
  ['::1', 128, 'ipv6'],
  // IPv4-compatible (::a.b.c.d) and IPv4-translated (::ffff:0:a.b.c.d) forms.
  // IPv4-mapped (::ffff:a.b.c.d) literals match the IPv4 subnets above directly.
  ['::', 96, 'ipv6'],
  ['::ffff:0:0:0', 96, 'ipv6'],
  // NAT64 and 6to4 embed an IPv4 address that may be private.
  ['64:ff9b::', 96, 'ipv6'],
  ['64:ff9b:1::', 48, 'ipv6'],
  ['100::', 64, 'ipv6'],
  ['2001::', 23, 'ipv6'],
  ['2001:db8::', 32, 'ipv6'],
  ['2002::', 16, 'ipv6'],
  ['3fff::', 20, 'ipv6'],
  ['fc00::', 7, 'ipv6'],
  ['fe80::', 10, 'ipv6'],
  ['fec0::', 10, 'ipv6'],
  ['ff00::', 8, 'ipv6'],
];

/** IPv6 is allowlist-only: an address is public only inside global unicast 2000::/3. */
const GLOBAL_UNICAST_V6: [address: string, prefix: number] = ['2000::', 3];

export class BlockedDestinationError extends Error {
  readonly code = 'ERR_BLOCKED_DESTINATION';

  constructor(reason: string) {
    super(`Request blocked: ${reason}`);
    this.name = 'BlockedDestinationError';
  }
}

/** Internal hostnames refused without a DNS lookup (plus anything under `.localhost`). */
const INTERNAL_HOSTNAMES = new Set(['localhost', 'metadata', 'metadata.google.internal']);

export interface DestinationGuard {
  isPublicIp: (address: string) => boolean;
  isIpLiteral: (host: string) => boolean;
  /** Connects only to addresses that pass the public-only lookup. Node's `fetch` uses it; Bun's ignores it. */
  dispatcher: Agent;
}

let loadedGuard: DestinationGuard | undefined;

/*
 * `node:net`, `node:dns` and `undici` load on the first request, not at
 * import: browser bundles of this package's root index include this module.
 */
export function loadGuard(): DestinationGuard {
  if (loadedGuard) return loadedGuard;
  const { BlockList, isIP } = require('node:net') as typeof import('node:net');
  const { Agent } = require('undici') as typeof import('undici');
  const nonPublic = new BlockList();
  for (const [address, prefix, family] of NON_PUBLIC_RANGES) {
    nonPublic.addSubnet(address, prefix, family);
  }
  const globalUnicastV6 = new BlockList();
  globalUnicastV6.addSubnet(GLOBAL_UNICAST_V6[0], GLOBAL_UNICAST_V6[1], 'ipv6');
  const operatorAllowed = new BlockList();
  const allowedNetworks = parseAllowedPrivateNetworks({
    value: process.env[ALLOWED_PRIVATE_NETWORKS_ENV],
    isIP,
  });
  for (const { address, prefix, family } of allowedNetworks) {
    operatorAllowed.addSubnet(address, prefix, family);
  }
  const isOperatorAllowed = (address: string) => {
    const family = isIP(address);
    if (family === 0) return false;
    return operatorAllowed.check(address, family === 6 ? 'ipv6' : 'ipv4');
  };
  const isPublicIp = (address: string) => {
    if (isOperatorAllowed(address)) return true;
    const family = isIP(address);
    if (family === 6) {
      return globalUnicastV6.check(address, 'ipv6') && !nonPublic.check(address, 'ipv6');
    }
    return family === 4 && !nonPublic.check(address, 'ipv4');
  };
  loadedGuard = {
    isPublicIp,
    isIpLiteral: (host) => isIP(host) !== 0,
    dispatcher: new Agent({ connect: { lookup: createPublicOnlyLookup(isPublicIp) } }),
  };
  return loadedGuard;
}

/** Drops the cached guard so the next request re-reads the operator allowlist. */
export function resetDestinationGuard(): void {
  loadedGuard = undefined;
}

/**
 * The lookup the socket connects with: it refuses the hostname unless every
 * address is public, so a DNS answer that changes after the pre-flight check
 * (DNS rebinding) cannot move the connection to an internal address.
 */
function createPublicOnlyLookup(isPublicIp: (address: string) => boolean): LookupFunction {
  return (hostname, options, callback) => {
    const dns = require('node:dns') as typeof import('node:dns');
    dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, '', 0);
      if (addresses.length === 0 || !addresses.every((a) => isPublicIp(a.address))) {
        return callback(
          new BlockedDestinationError(`${hostname} does not resolve to a public address`),
          '',
          0,
        );
      }
      if (options.all) return callback(null, addresses);
      return callback(null, addresses[0]!.address, addresses[0]!.family);
    });
  };
}

async function assertResolvesToPublic({
  url,
  guard,
}: {
  url: URL;
  guard: DestinationGuard;
}): Promise<void> {
  if (guard.isIpLiteral(url.hostname.replace(/^\[(.*)\]$/, '$1'))) return;
  // Loaded per call (cached by Node) so tests can replace `lookup`.
  const dns = require('node:dns') as typeof import('node:dns');
  const addresses = await new Promise<LookupAddress[]>((resolve, reject) => {
    dns.lookup(url.hostname, { all: true }, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  });
  if (addresses.length === 0 || !addresses.every((a) => guard.isPublicIp(a.address))) {
    throw new BlockedDestinationError(`${url.hostname} does not resolve to a public address`);
  }
}

function assertPublicHttpUrl({ url, guard }: { url: URL; guard: DestinationGuard }): void {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new BlockedDestinationError(`unsupported URL scheme ${url.protocol}`);
  }
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  if (guard.isIpLiteral(host) && !guard.isPublicIp(host)) {
    throw new BlockedDestinationError(`${url.hostname} is not a public address`);
  }
  const hostname = host.replace(/\.$/, '').toLowerCase();
  if (INTERNAL_HOSTNAMES.has(hostname) || hostname.endsWith('.localhost')) {
    throw new BlockedDestinationError(`${url.hostname} is an internal hostname`);
  }
}

/** Every check a destination must pass before a request goes to it. */
export async function assertPublicDestination({
  url,
  guard,
}: {
  url: URL;
  guard: DestinationGuard;
}): Promise<void> {
  assertPublicHttpUrl({ url, guard });
  await assertResolvesToPublic({ url, guard });
}
