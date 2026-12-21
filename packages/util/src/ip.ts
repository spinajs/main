import { BlockList, isIP, isIPv6 } from 'node:net';
import { InvalidArgument } from '@spinajs/exceptions';

export const DEFAULT_IPV6_PREFIX = 64;

const MIN_PREFIX = 16;
const MAX_PREFIX = 128;

/** The eight 16-bit groups of an IPv6 address, or null when `ip` is not one. */
function groupsOf(ip: string): number[] | null {
  let s = ip.includes('%') ? ip.slice(0, ip.indexOf('%')) : ip;
  if (!isIPv6(s)) return null;
  if (s.includes('.')) {
    const colon = s.lastIndexOf(':');
    const [a, b, c, d] = s.slice(colon + 1).split('.').map(Number);
    s = `${s.slice(0, colon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, rest] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = rest ? rest.split(':') : [];
  const fill = rest === undefined ? 0 : 8 - h.length - t.length;
  return [...h, ...new Array<string>(fill).fill('0'), ...t].map((x) => parseInt(x, 16));
}

/** RFC 5952: the first longest run of two or more zero groups becomes `::`. */
function compress(groups: readonly number[]): string {
  let bestAt = -1;
  let bestLen = 1;
  for (let i = 0; i < groups.length; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < groups.length && groups[j] === 0) j++;
    if (j - i > bestLen) {
      bestAt = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = (from: number, to: number) => groups.slice(from, to).map((g) => g.toString(16)).join(':');
  return bestAt < 0 ? hex(0, groups.length) : `${hex(0, bestAt)}::${hex(bestAt + bestLen, groups.length)}`;
}

/** Throttle key form of a client address: IPv6 is masked to `<network>/<prefix>`; IPv4, IPv4-mapped and non-addresses stay as given. */
export function throttleIp(ip: string, v6Prefix: number): string {
  if (!Number.isInteger(v6Prefix) || v6Prefix < MIN_PREFIX || v6Prefix > MAX_PREFIX) {
    throw new InvalidArgument(`IPv6 throttle prefix must be an integer from ${MIN_PREFIX} to ${MAX_PREFIX}, got ${v6Prefix}`);
  }
  const groups = groupsOf(ip);
  if (!groups) return ip;
  // ::ffff:a.b.c.d is an IPv4 client reaching a dual-stack socket.
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) return ip;
  const network = groups.map((g, i) => {
    const bits = Math.min(16, Math.max(0, v6Prefix - 16 * i));
    return bits === 0 ? 0 : g & (0xffff << (16 - bits)) & 0xffff;
  });
  return `${compress(network)}/${v6Prefix}`;
}

export interface ICidr {
  readonly network: string;
  readonly prefix: number;
  readonly type: 'ipv4' | 'ipv6';
}

function toBigInt(address: string, version: 4 | 6): bigint {
  if (version === 4) return address.split('.').reduce((n, part) => (n << 8n) | BigInt(Number(part)), 0n);
  let text = address;
  let tail: bigint[] = [];
  // The address passed isIP, so a dot can only be in an embedded IPv4 suffix after the last ':'.
  const dotted = text.slice(text.lastIndexOf(':') + 1);
  if (dotted.includes('.')) {
    const v4 = toBigInt(dotted, 4);
    tail = [v4 >> 16n, v4 & 0xffffn];
    text = text.slice(0, -dotted.length) + 'x';
  }
  const [head, rest] = text.split('::');
  const groups = (s: string | undefined) => (s ? s.split(':').filter((g) => g !== 'x') : []);
  const left = groups(head).map((g) => BigInt(parseInt(g, 16)));
  const right = rest === undefined ? [] : groups(rest).map((g) => BigInt(parseInt(g, 16)));
  const fill = 8 - left.length - right.length - tail.length;
  const all = [...left, ...(rest === undefined ? [] : Array<bigint>(fill).fill(0n)), ...right, ...tail];
  return all.reduce((n, g) => (n << 16n) | g, 0n);
}

/**
 * `10.0.0.0/8`, `2001:db8::/32`, or a single address; null when malformed, when it carries a zone id (`%eth0`), or
 * when host bits are set (`10.0.0.1/8`: strict, so a typo cannot widen the range).
 */
export function parseCidr(value: unknown): ICidr | null {
  if (typeof value !== 'string' || value.includes('%')) return null;
  const [network, bits, ...rest] = value.split('/');
  const v = isIP(network);
  if (v === 0 || rest.length > 0) return null;
  const max = v === 4 ? 32 : 128;
  const prefix = bits === undefined ? max : /^\d{1,3}$/.test(bits) ? Number(bits) : NaN;
  if (!(prefix >= 0 && prefix <= max)) return null;
  const host = (1n << BigInt(max - prefix)) - 1n;
  if ((toBigInt(network, v as 4 | 6) & host) !== 0n) return null;
  return { network, prefix, type: v === 4 ? 'ipv4' : 'ipv6' };
}

/**
 * A test for "the address lies in one of `cidrs`" ({@link parseCidr} rules), or null when any entry is malformed. A
 * value that is no IP address, or carries a zone id, matches nothing. IPv4 and IPv4-mapped IPv6 forms match each
 * other, so an IPv6 range covering `::ffff:0:0/96` (`::/0` does) matches IPv4 addresses too.
 */
export function cidrMatcher(cidrs: readonly unknown[]): ((ip: string) => boolean) | null {
  const list = new BlockList();
  for (const c of cidrs) {
    const p = parseCidr(c);
    if (!p) return null;
    list.addSubnet(p.network, p.prefix, p.type);
  }
  return (ip: string): boolean => {
    if (typeof ip !== 'string' || ip.includes('%')) return false;
    const v = isIP(ip);
    return v !== 0 && list.check(ip, v === 4 ? 'ipv4' : 'ipv6');
  };
}
