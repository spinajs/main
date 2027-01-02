import { getOwnPath, toEpochMs } from '@spinajs/util';
import type { Value } from './filter.js';

/** A ref names no value, or one that a comparison cannot hold. */
export const MISSING: unique symbol = Symbol('missing');

type Literal = Exclude<Value, null | { readonly ref: string }>;

/** The value at `path`: own properties only, each read once. A getter that throws is a missing value. */
export function readOwn(from: unknown, path: readonly string[]): unknown {
  try {
    const v = getOwnPath(from, path);
    return v === undefined ? MISSING : v;
  } catch {
    return MISSING;
  }
}

/** A scalar as it is, a Date as ISO text, a list of strings and finite numbers as a frozen copy; anything else is missing. */
export function literalOf(v: unknown): Literal | typeof MISSING {
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : MISSING;
  try {
    if (Array.isArray(v)) return literalList(v);
    const time = toEpochMs(v);
    return time === undefined ? MISSING : new Date(time).toISOString();
  } catch {
    return MISSING;
  }
}

function literalList(v: readonly unknown[]): readonly (string | number)[] | typeof MISSING {
  const length = v.length;
  const out: (string | number)[] = [];
  for (let i = 0; i < length; i++) {
    if (!(i in v)) return MISSING;
    const item = v[i];
    if (typeof item !== 'string' && !(typeof item === 'number' && Number.isFinite(item))) return MISSING;
    out.push(item);
  }
  return Object.freeze(out);
}
