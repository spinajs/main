import type { IncomingHttpHeaders } from 'node:http';
import { BlockList, isIP } from 'node:net';
import type * as express from 'express';
import { Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { InvalidOption } from '@spinajs/exceptions';
import { ServerMiddleware } from '../interfaces.js';
import type { IMiddlewareContext } from '../interfaces.js';

/**
 * `http.trustProxy` (and `authn.http.trustProxy`): which proxies in front of the app are trusted.
 * null, undefined, false or 0: none, the socket address is the client. true: one hop (never trust-all).
 * A number: that many hops. A string (comma-separated) or an array: addresses, CIDRs and the names
 * `loopback`, `linklocal`, `uniquelocal` (express's ranges).
 */
export type TrustProxySetting = number | boolean | string | readonly string[] | null | undefined;

/** A parsed {@link TrustProxySetting}, from {@link parseTrustProxy}. */
export type ProxyTrust = { readonly hops: number } | { readonly list: BlockList };

const NAMED: Readonly<Record<string, readonly string[]>> = {
  loopback: ['127.0.0.0/8', '::1/128'],
  linklocal: ['169.254.0.0/16', 'fe80::/10'],
  uniquelocal: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'],
};

const unmapped = (addr: string): string => (addr.toLowerCase().startsWith('::ffff:') && isIP(addr.slice(7)) === 4 ? addr.slice(7) : addr);

/** The address with IPv4-mapped IPv6 unmapped, or undefined when it is not an IP. */
function ipOf(value: string | undefined): string | undefined {
  // isIP accepts an IPv6 zone id (`fe80::1%eth0`, any text after the %), which would reach realIp and the throttle key.
  if (typeof value !== 'string' || value.includes('%')) return undefined;
  const addr = unmapped(value.trim());
  return isIP(addr) === 0 ? undefined : addr;
}

/**
 * {@link ipOf} of the socket's own address, without the zone id Node appends to a link-local peer (`fe80::1%eth0`).
 * The kernel sets it, not the client, so it is dropped here, while one in X-Forwarded-For or a trust entry is refused.
 */
function peerIpOf(value: string | undefined): string | undefined {
  return ipOf(typeof value === 'string' ? value.split('%')[0] : undefined);
}

const familyOf = (addr: string) => (isIP(addr) === 4 ? 'ipv4' : 'ipv6');

/** Parses a {@link TrustProxySetting}; anything else, or a list entry that is no address or CIDR, throws an InvalidOption naming `key`. */
export function parseTrustProxy(value: unknown, key: string): ProxyTrust {
  const expected = `${key} must be a hop count >= 0, a list of addresses and CIDRs, or null`;
  if (value === undefined || value === null || value === false) return { hops: 0 };
  if (value === true) return { hops: 1 };
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0) throw new InvalidOption(`${expected}; got ${value}`);
    return { hops: value };
  }
  if (typeof value !== 'string' && !Array.isArray(value)) throw new InvalidOption(`${expected}; got ${typeof value}`);

  const list = new BlockList();
  const entries = (typeof value === 'string' ? value.split(',') : (value as unknown[])).map((e) => (typeof e === 'string' ? e.trim() : e)).filter((e) => e !== '');
  for (const entry of entries.flatMap((e): unknown[] => (typeof e === 'string' && Object.prototype.hasOwnProperty.call(NAMED, e) ? [...NAMED[e]] : [e]))) {
    const [address, prefix, extra] = typeof entry === 'string' ? entry.split('/') : [];
    const ip = ipOf(address);
    const bits = ip !== undefined && familyOf(ip) === 'ipv4' ? 32 : 128;
    if (ip === undefined || extra !== undefined || (prefix !== undefined && !(/^\d{1,3}$/.test(prefix) && Number(prefix) <= bits))) {
      throw new InvalidOption(`${key} entry ${JSON.stringify(entry) ?? String(entry)} is not an address, a CIDR or one of ${Object.keys(NAMED).join(', ')}`);
    }
    if (prefix === undefined) list.addAddress(ip, familyOf(ip));
    else list.addSubnet(ip, Number(prefix), familyOf(ip));
  }
  return { list };
}

/**
 * `override` when it is set (not null or undefined), else `shared` (`http.trustProxy`): for a package that keeps its own
 * trust key on top of http's. Throws like {@link parseTrustProxy}, naming the key whose value is bad.
 */
export function parseTrustProxyOverride(override: unknown, overrideKey: string, shared: unknown): ProxyTrust {
  return override === null || override === undefined ? parseTrustProxy(shared, 'http.trustProxy') : parseTrustProxy(override, overrideKey);
}

const NO_PROXY: ProxyTrust = Object.freeze({ hops: 0 });

/** The trust {@link RealIp} resolved for this request (`req.storage.proxyTrust`); no proxy when RealIp did not run. */
export function requestProxyTrust(req: { storage?: { proxyTrust?: ProxyTrust } }): ProxyTrust {
  return req.storage?.proxyTrust ?? NO_PROXY;
}

/**
 * Whether the immediate peer is a trusted proxy: any peer for a hop count >= 1, a listed peer for a list. A Unix socket
 * or pipe gives no peer address (undefined), so only a hop count can trust it.
 */
export function isTrustedPeer(trust: ProxyTrust, peer: string | undefined): boolean {
  if (peer === undefined) return 'hops' in trust && trust.hops > 0;
  const ip = peerIpOf(peer);
  if (ip === undefined) return false;
  return 'hops' in trust ? trust.hops > 0 : trust.list.check(ip, familyOf(ip));
}

/**
 * The client address: walk from the socket address over the X-Forwarded-For entries, right to left, while the
 * current address is a trusted proxy (a hop count trusts that many steps). An entry that is not an IP stops the walk;
 * the result is always an IP or undefined. A Unix socket or pipe has no address: it is the first hop of a hop count, and
 * without one the client is undefined.
 */
export function trustedClientAddress(socketAddress: string | undefined, forwardedFor: string | readonly string[] | undefined, trust: ProxyTrust): string | undefined {
  let client = peerIpOf(socketAddress);
  if (client === undefined && socketAddress !== undefined) return undefined;

  const xff = typeof forwardedFor === 'string' ? forwardedFor : (forwardedFor ?? []).join(',');
  const entries = xff === '' ? [] : xff.split(',').reverse();
  for (let step = 0; step < entries.length; step++) {
    if ('hops' in trust ? step >= trust.hops : client === undefined || !trust.list.check(client, familyOf(client))) break;
    const next = ipOf(entries[step]);
    if (next === undefined) break;
    client = next;
  }
  return client;
}

const firstOf = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim().toLowerCase() || undefined;

/**
 * The app's origin as the client sees it. X-Forwarded-Proto and -Host count only from a trusted peer
 * ({@link isTrustedPeer}); as in express, their first value is the client's side.
 */
export function requestOrigin(req: { headers: express.Request['headers']; socket?: { remoteAddress?: string; encrypted?: boolean } }, trust: ProxyTrust): string {
  const viaProxy = isTrustedPeer(trust, req.socket?.remoteAddress);
  const proto = (viaProxy ? firstOf(req.headers['x-forwarded-proto']) : undefined) ?? (req.socket?.encrypted ? 'https' : 'http');
  const host = (viaProxy ? firstOf(req.headers['x-forwarded-host']) : undefined) ?? req.headers.host?.toLowerCase() ?? '';
  return `${proto === 'https' ? 'https' : 'http'}://${host}`;
}

/** What RealIp reads: a request, or a socket.io handshake shaped like one. */
export interface ClientAddressSource {
  readonly headers: Readonly<IncomingHttpHeaders>;
  readonly socket?: { readonly remoteAddress?: string };
}

/**
 * Writes `req.storage.realIp`, the one client address of the app: through `http.trustProxy`, or the trust a subclass
 * registered over RealIp resolves ({@link RealIp.proxyTrust}); without one, the socket address. A subclass that reads
 * the address elsewhere (a CDN header) overrides {@link RealIp.clientAddress}. Also writes the trust it used to
 * `req.storage.proxyTrust`, so later middlewares need not parse the setting again.
 */
@Injectable(ServerMiddleware)
export class RealIp extends ServerMiddleware {
  @Config('http.trustProxy')
  protected TrustProxy: TrustProxySetting;

  private trust?: ProxyTrust;

  constructor() {
    super();
    this.Order = 1;
  }

  /** Parses the trust, so a bad setting fails the boot. */
  public async resolve(): Promise<void> {
    this.effectiveTrust();
    await super.resolve();
  }

  /** The effective trust, parsed once; override it to honour another setting. */
  protected proxyTrust(): ProxyTrust {
    return parseTrustProxy(this.TrustProxy, 'http.trustProxy');
  }

  /** The trust {@link RealIp.proxyTrust} resolves, parsed once; what `onBefore` stores as `req.storage.proxyTrust`. */
  public effectiveTrust(): ProxyTrust {
    return (this.trust ??= this.proxyTrust());
  }

  /** The client address by this RealIp's rule; override it to read another header. onBefore and http-socket both call it. */
  public clientAddress(req: ClientAddressSource): string | undefined {
    return trustedClientAddress(req.socket?.remoteAddress, req.headers['x-forwarded-for'], this.effectiveTrust());
  }

  public onBefore({ req, storage }: IMiddlewareContext): void {
    storage.proxyTrust = this.effectiveTrust();
    storage.realIp = this.clientAddress(req);
  }
}
