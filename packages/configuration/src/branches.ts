import _ from 'lodash';
import { ConfigVar } from '@spinajs/configuration-common';
import { InvalidConfiguration } from './exception.js';

export const UNSAFE_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export type BranchValues = ReadonlyMap<string, unknown>;

// The JSON file source tags every root section of a file with the files it came from.
const FILE_TAG = '__file__';

type Override = [at: string[], value: unknown];

/** The first own key of `value`, at any depth, that names a prototype member; undefined when it holds none. */
export function reservedKeyIn(value: unknown, seen = new Set<object>()): string | undefined {
  if (value === null || typeof value !== 'object' || seen.has(value)) return undefined;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    const found = UNSAFE_PATH_SEGMENTS.has(key) ? key : reservedKeyIn(child, seen);
    if (found !== undefined) return found;
  }
  return undefined;
}

const holdsDot = (key: string): boolean => key === '' || key.includes('.');

// A protocol value is read here, once (CB-D6). One that is not ready yet (fs-path:// before the fs service is up) would
// be kept as null for good: it stays the lazy value instead, and each read resolves it (CB-D6b).
function readAtLoad(variable: ConfigVar): unknown {
  const value: unknown = variable.get();
  return value === null || value === undefined ? variable : value;
}

// What a read answers for a value of a branch: a lazy value reads null until it is ready, as one of the shared tree does.
const resolved = (value: unknown): unknown => (value instanceof ConfigVar ? ((value.get() as unknown) ?? null) : value);

/**
 * A branch tree as values by dotted path. Only plain objects are walked, so an array is replaced whole; so is an object
 * that holds an empty key or a key with a dot, which cannot be a path segment. A protocol value that is not ready is
 * kept as its ConfigVar. Throws InvalidConfiguration for a tree that is no plain object and for such a key at its root.
 */
export function flattenBranch(tree: unknown, at: readonly string[] = [], into = new Map<string, unknown>()): Map<string, unknown> {
  if (!_.isPlainObject(tree)) {
    if (at.length === 0) throw new InvalidConfiguration('a configuration branch is an object of configuration values');
    into.set(at.join('.'), tree instanceof ConfigVar ? readAtLoad(tree) : tree);
    return into;
  }
  const entries = Object.entries(tree as Record<string, unknown>).filter(([key]) => key !== FILE_TAG);
  const dotted = entries.find(([key]) => holdsDot(key));
  if (dotted === undefined) {
    for (const [key, child] of entries) flattenBranch(child, [...at, key], into);
  } else if (at.length === 0) {
    throw new InvalidConfiguration(`the root key ${JSON.stringify(dotted[0])} is empty or holds a dot: write it as nested objects`);
  } else {
    into.set(at.join('.'), Object.fromEntries(entries));
  }
  return into;
}

const isAtOrBelow = (path: string, prefix: string): boolean => path === prefix || path.startsWith(`${prefix}.`);

/** The values of `values` at or below the root key `root`. */
export function valuesUnder(values: BranchValues, root: string): BranchValues {
  const under = new Map<string, unknown>();
  for (const [path, value] of values) if (isAtOrBelow(path, root)) under.set(path, value);
  return under;
}

/**
 * One map of `layers`, the weakest first. Within a layer both of two nested paths stay (the more specific one wins when
 * read); a path of a stronger layer removes the weaker layers' paths at or below it.
 */
export function stackValues(layers: readonly BranchValues[]): BranchValues | undefined {
  const present = layers.filter((layer) => layer.size !== 0);
  if (present.length <= 1) return present[0];
  const stacked = new Map(present[0]);
  for (const layer of present.slice(1)) {
    const weaker = [...stacked.keys()];
    for (const key of layer.keys()) {
      for (const path of weaker) if (isAtOrBelow(path, key)) stacked.delete(path);
    }
    for (const [key, value] of layer) stacked.set(key, value);
  }
  return stacked;
}

const startsWith = (path: readonly string[], prefix: readonly string[]): boolean => prefix.length <= path.length && _.isEqual(path.slice(0, prefix.length), prefix);

// The most specific value at or above `segments`, and the values below it relative to `segments`.
function partition(segments: readonly string[], values: BranchValues): { above: Override | undefined; below: Override[] } {
  let above: Override | undefined;
  const below: Override[] = [];
  for (const [path, value] of values) {
    const at = path.split('.');
    if (startsWith(segments, at)) {
      if (above === undefined || at.length > above[0].length) above = [at, value];
    } else if (startsWith(at, segments) && !at.some((s) => UNSAFE_PATH_SEGMENTS.has(s))) {
      below.push([at.slice(segments.length), value]);
    }
  }
  return { above, below };
}

function layOver(base: unknown, below: Override[], copy: (node: unknown) => object): object {
  const root = copy(base);
  const fresh = new Set<object>([root]);
  for (const [at, value] of below.sort((a, b) => a[0].length - b[0].length)) {
    let node = root;
    for (const key of at.slice(0, -1)) {
      const existing: unknown = Reflect.get(node, key);
      if (typeof existing === 'object' && existing !== null && fresh.has(existing)) {
        node = existing;
        continue;
      }
      const child = copy(existing);
      fresh.add(child);
      Reflect.set(node, key, child);
      node = child;
    }
    // Not _.set: it reads the old value first, which would resolve the lazy var being replaced.
    Reflect.set(node, at[at.length - 1], resolved(value));
  }
  return root;
}

/** `unready`: the value is the null of a lazy value that is not ready yet, so the read answers its default if it has one. */
export interface BranchedValue {
  value: unknown;
  unready?: true;
}

/**
 * What a read of `segments` answers once `values` lie over `config`: the value of the most specific path at or above
 * `segments`, with every value below `segments` laid in. Only the objects on the way to such a value are copied, by
 * `copy`; everything else is `config`'s own value. A lazy value (CB-D6b) is resolved here, on every read. Undefined
 * when no value touches `segments`.
 */
export function branchedValue(config: object, segments: readonly string[], values: BranchValues, copy: (node: unknown) => object): BranchedValue | undefined {
  const { above, below } = partition(segments, values);
  if (above === undefined && below.length === 0) return undefined;
  const top = above === undefined ? undefined : resolved(above[1]);
  const base: unknown = above === undefined ? _.get(config, [...segments]) : segments.length === above[0].length ? top : _.get(top, segments.slice(above[0].length));
  if (below.length !== 0) return { value: layOver(base, below, copy) };
  return base === null && above !== undefined && above[1] instanceof ConfigVar ? { value: base, unready: true } : { value: base };
}
