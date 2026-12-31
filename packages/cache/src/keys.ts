import { createHash } from 'node:crypto';
import { LazyInject, PerChildInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { compareStrings } from '@spinajs/util';
import { CacheScope } from './contracts.js';

/**
 * The keys of cache entries. A change of what it answers is a change of every stored key. One per container: a child
 * container has scopes of its own.
 */
@PerChildInstance()
export class CacheKeys {
  // Read for every key, so a scope registered after the first use of a cache counts too.
  @LazyInject(Array.chainOf(CacheScope))
  protected Scopes: Promise<CacheScope[]>;

  /**
   * The key of an entry in its store: the cache, the segments of every scope, then `key`. null when a scope says not to
   * cache here. Encoded parts never contain '/', so the first '//' ends the prefix and no name or segment can forge
   * another's. An empty part is written '%', which encodeURIComponent never produces: left empty it would put a '//'
   * inside the prefix.
   */
  public async storeKey(cache: string, key: string): Promise<string | null> {
    const segments = await this.segments();
    if (segments === null) return null;
    return `${[cache, ...segments].map((part) => (part === '' ? '%' : encodeURIComponent(part))).join('/')}//${key}`;
  }

  /**
   * Each scope as its class name, its count and its own segments, so that no two answers give one key, also between
   * processes that register different scopes. Ordered by class name, not by registration.
   */
  private async segments(): Promise<readonly string[] | null> {
    const scopes = [...(await this.Scopes)].sort((a, b) => compareStrings(a.constructor.name, b.constructor.name));
    const segments: string[] = [];
    for (const scope of scopes) {
      const own = scope.segments();
      if (own === null) return null;
      segments.push(scope.constructor.name, String(own.length), ...own);
    }
    return segments;
  }
}

function refuse(path: string, what: string): never {
  throw new InvalidArgument(
    `hashKey: the part at ${path} is ${what}, which has no key encoding; pass a plain value instead (a string, number, bigint, boolean, null, ` +
      `plain object, array, Date, Map, Set or bytes), such as a luxon DateTime's toISO() or toMillis(), or a model's primary key`,
    'parts',
  );
}

// A class prototype owns its constructor; an Object.create prototype does not, and another realm's fails instanceof Object.
function describeInstance(proto: unknown): string {
  if (proto instanceof Object) {
    const ctor: unknown = Object.getOwnPropertyDescriptor(proto, 'constructor')?.value;
    if (typeof ctor === 'function' && ctor.prototype === proto) return `an instance of ${ctor.name}`;
  }
  return 'an object whose prototype is not Object.prototype (made in another realm or by Object.create)';
}

const listOf = (items: string[]): string => `[${items.join(',')}]`;

function encodeContainer(value: object, path: string, seen: object[]): string {
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const [i, item] of value.entries()) items.push(encodePart(item, `${path}[${i}]`, seen));
    return listOf(items);
  }
  if (value instanceof Date) return `D${value.getTime()}`;
  if (ArrayBuffer.isView(value)) return `x${Object.prototype.toString.call(value).slice(8, -1)}(${Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex')})`;
  if (value instanceof Map) return `M${listOf([...value].map(([key, item]) => `${encodePart(key, `${path}<key>`, seen)}:${encodePart(item, `${path}<value>`, seen)}`).sort())}`;
  if (value instanceof Set) return `S${listOf([...value].map((item) => encodePart(item, `${path}<item>`, seen)).sort())}`;
  const proto: unknown = Object.getPrototypeOf(value);
  // Not hashed by its fields: two classes with equal fields would share a key, and lazy state inside an instance changes them.
  if (proto !== Object.prototype && proto !== null) refuse(path, describeInstance(proto));
  const entries: string[] = [];
  for (const [key, item] of Object.entries(value)) if (item !== undefined) entries.push(`${JSON.stringify(key)}:${encodePart(item, `${path}.${key}`, seen)}`);
  return `{${entries.sort().join(',')}}`;
}

/** Type-tagged and prefix-free, so two parts encode alike only when they are equal. */
function encodePart(value: unknown, path: string, seen: object[]): string {
  switch (typeof value) {
    // JSON quoting keeps a string from reading as structure and escapes lone surrogates, which UTF-8 would turn into U+FFFD.
    case 'string':
      return JSON.stringify(value);
    case 'number':
      return `n${value}`;
    case 'bigint':
      return `i${String(value)}`;
    case 'boolean':
      return value ? 't' : 'f';
    case 'undefined':
      return 'u';
    case 'object': {
      if (value === null) return 'l';
      if (seen.includes(value)) refuse(path, 'a cycle');
      seen.push(value);
      const encoded = encodeContainer(value, path, seen);
      seen.pop();
      return encoded;
    }
    default:
      return refuse(path, `a ${typeof value}`);
  }
}

/**
 * A short key for parts too long or too structured to be a key: a statement and its bindings.
 * Equal parts give equal keys: strings by value, object keys and map and set entries in any order, -0 as 0.
 */
export function hashKey(parts: readonly unknown[]): string {
  return createHash('sha256').update(encodePart(parts, '$', [])).digest('base64url');
}
