import { dateTimeOf } from './brand.js';
import { compareStrings } from './string.js';

export interface ICustomDataType {
  dataType: string;
  value: any;
}

/**
 * `JSON.stringify` replacer that serializes types the JSON spec drops or flattens: `Map`, `Set` and `Date` are
 * encoded as tagged objects so {@link reviver} can restore them. An invalid Date is tagged with `value: null`.
 *
 * A Date reaches a replacer already turned into a string by its `toJSON`, so the Date tag reads the raw value from
 * the holder, which `JSON.stringify` passes as `this`. Called as a plain function, it tags `Map` and `Set` only.
 */
export function replacer(this: unknown, key: string, value: unknown) {
  const raw = this !== null && typeof this === 'object' ? (this as Record<string, unknown>)[key] : value;
  const time = dateTimeOf(raw);
  if (time !== undefined) {
    return { dataType: 'Date', value: Number.isNaN(time) ? null : new Date(time).toISOString() };
  } else if (value instanceof Map) {
    return {
      dataType: 'Map',
      value: Array.from(value.entries()), // or with spread: value: [...value]
    };
  } else if (value instanceof Set) {
    return {
      dataType: 'Set',
      value: Array.from(value.values()),
    };
  } else {
    return value;
  }
}

/**
 * `JSON.parse` reviver paired with {@link replacer}: restores `Map`, `Set` and `Date` values that were
 * encoded as tagged objects.
 */
export function reviver(_: string, value: ICustomDataType) {
  if (typeof value === 'object' && value !== null) {
    if (value.dataType === 'Map') {
      return new Map(value.value);
    }
    if (value.dataType === 'Set') {
      return new Set(value.value);
    }
    if (value.dataType === 'Date') {
      return new Date(typeof value.value === 'string' ? value.value : NaN);
    }
  }
  return value;
}

/**
 * `JSON.stringify` that preserves `Map` / `Set` / `Date` via {@link replacer}.
 *
 * @param value - value to serialize
 * @param space - optional indentation ( number of spaces or string )
 * @example
 * jsonStringify({ tags: new Set(['a', 'b']) });
 */
export function jsonStringify(value: unknown, space?: string | number): string {
  return JSON.stringify(value, replacer, space);
}

/**
 * `JSON.parse` that restores `Map` / `Set` / `Date` via {@link reviver}.
 *
 * @param text - JSON text produced by {@link jsonStringify}
 */
export function jsonParse<T = unknown>(text: string): T {
  return JSON.parse(text, reviver) as T;
}

/**
 * Parses JSON, returning `fallback` instead of throwing on malformed input.
 * Uses the {@link reviver} so `Map` / `Set` / `Date` are restored on success.
 *
 * @param text - JSON text ( or any value; non-strings yield the fallback )
 * @param fallback - value returned when parsing fails
 * @example
 * safeParse<number[]>(req.query.ids, []); // never throws
 */
export function safeParse<T = unknown>(text: string, fallback: T): T {
  if (typeof text !== 'string') {
    return fallback;
  }
  try {
    return JSON.parse(text, reviver) as T;
  } catch {
    return fallback;
  }
}

/**
 * `value` as `JSON.parse(JSON.stringify(value))` gives it back: what a JSON column or body holds ( `toJSON` called, a
 * Date as its ISO string, `undefined` and functions dropped from objects, `null` in arrays ). Throws where
 * `JSON.stringify` would silently change the value or fail.
 *
 * @throws TypeError, its message naming the dotted path ( or "the value" at the top ): a non-finite number ( NaN,
 *   Infinity, -Infinity ) at any depth, which JSON writes as null; a bigint; a cycle; a top-level value with no JSON
 *   form ( undefined, a function, a symbol ); any other `JSON.stringify` failure, kept as `cause`
 * @example
 * jsonValue({ at: new Date(0), skip: undefined }); // { at: '1970-01-01T00:00:00.000Z' }
 * jsonValue({ mail: { retries: NaN } }); // TypeError: jsonValue: NaN at mail.retries is not a JSON number
 */
export function jsonValue<T = unknown>(value: unknown): T {
  // Each object JSON.stringify enters, with its path and the object holding it; the root's holder is not in it.
  const entered = new Map<object, { path: string; holder: object }>();
  let rootKind = 'undefined';
  let failure: TypeError | undefined;
  const fail = (message: string): never => {
    throw (failure = new TypeError(`jsonValue: ${message}`));
  };

  function check(this: object, key: string, v: unknown): unknown {
    const parent = entered.get(this);
    const path = parent === undefined ? '' : parent.path === '' ? key : `${parent.path}.${key}`;
    if (parent === undefined) rootKind = typeof v;
    const what = (thing: string): string => (path === '' ? `the value, ${thing},` : `${thing} at ${path}`);
    const n = v instanceof Number ? v.valueOf() : v;
    if (typeof n === 'number' && !Number.isFinite(n)) fail(`${what(String(n))} is not a JSON number`);
    if (typeof v === 'bigint') fail(`${what('a bigint')} has no JSON form`);
    if (v !== null && typeof v === 'object') {
      if (isHolding(this, v)) fail(`the value holds a cycle at ${path}`);
      entered.set(v, { path, holder: this });
    }
    return v;
  }

  function isHolding(holder: object | undefined, v: object): boolean {
    for (let h = holder; h !== undefined; h = entered.get(h)?.holder) {
      if (h === v) return true;
    }
    return false;
  }

  let text: string | undefined;
  try {
    text = JSON.stringify(value, check);
  } catch (error) {
    if (error === failure) throw error;
    throw new TypeError(`jsonValue: the value cannot be written as JSON: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (text === undefined) throw new TypeError(`jsonValue: the value has no JSON form (${rootKind})`);
  return JSON.parse(text) as T;
}

/**
 * `JSON.stringify` with object keys sorted by code unit, so two objects that differ only in key order give the same
 * text: a stable input for a hash or a cache key. Array order is kept. Otherwise it follows `JSON.stringify`
 * ( `toJSON` is called, `undefined` and functions are dropped from objects and become `null` in arrays, non-finite
 * numbers become `null` ), except that a top-level value JSON cannot hold gives `'null'` instead of `undefined`.
 *
 * @throws TypeError on a cycle or a `bigint`, as `JSON.stringify` does
 * @example
 * stableStringify({ b: 1, a: [2, { d: 3, c: 4 }] }); // '{"a":[2,{"c":4,"d":3}],"b":1}'
 */
export function stableStringify(value: unknown): string {
  return writeStable(value, '', new Set()) ?? 'null';
}

function writeStable(value: unknown, key: string, path: Set<object>): string | undefined {
  let v = value;
  if ((v !== null && typeof v === 'object') || typeof v === 'bigint') {
    const toJSON = (v as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') v = toJSON.call(v, key);
  }
  if (v instanceof Number || v instanceof String || v instanceof Boolean) v = v.valueOf();
  if (v === null || typeof v !== 'object') return JSON.stringify(v);

  if (path.has(v)) throw new TypeError('stableStringify: the value holds a cycle');
  path.add(v);
  try {
    if (Array.isArray(v)) {
      return `[${v.map((x, i) => writeStable(x, String(i), path) ?? 'null').join(',')}]`;
    }
    const o = v as Record<string, unknown>;
    const parts: string[] = [];
    for (const k of Object.keys(o).sort(compareStrings)) {
      const text = writeStable(o[k], k, path);
      if (text !== undefined) parts.push(`${JSON.stringify(k)}:${text}`);
    }
    return `{${parts.join(',')}}`;
  } finally {
    path.delete(v);
  }
}

/** `JSON.stringify` that answers `undefined` instead of throwing ( a cycle, a BigInt ); also `undefined` for a value JSON has no form for. */
export function tryStringify(v: unknown): string | undefined {
  try {
    return JSON.stringify(v);
  } catch {
    return undefined;
  }
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const NUMBER_STARTS = new Set('-0123456789');
const NUMBER_CHARS = new Set('-+.0123456789eE');
const MIN_NORMAL_DOUBLE = 2 ** -1022;

/**
 * Whether JSON text holds a number that `JSON.parse` may merge with another one: more than 15 significant digits, or
 * outside the normal range of a double ( `1e400`, `1e-400` ). Two texts with such numbers can differ and still parse
 * to equal values. Digits inside strings do not count. A number that a double does hold ( `9007199254740992` ) can
 * answer `true` as well. The time grows linearly with the text.
 *
 * @param text - text that `JSON.parse` accepts
 * @example
 * holdsLossyNumber('{"id":12345678901234567891}'); // true
 * holdsLossyNumber('{"id":"12345678901234567891","n":1.50}'); // false
 */
export function holdsLossyNumber(text: string): boolean {
  // Index loops, no regular expression: the scan stays linear and off the stack for text of any length.
  let at = 0;
  while (at < text.length) {
    if (text.charCodeAt(at) === QUOTE) {
      at = endOfString(text, at);
    } else if (NUMBER_STARTS.has(text.charAt(at))) {
      const start = at;
      while (at < text.length && NUMBER_CHARS.has(text.charAt(at))) at++;
      if (isLossyNumber(text.slice(start, at))) return true;
    } else {
      at++;
    }
  }
  return false;
}

function endOfString(text: string, start: number): number {
  let at = start + 1;
  while (at < text.length && text.charCodeAt(at) !== QUOTE) at += text.charCodeAt(at) === BACKSLASH ? 2 : 1;
  return at + 1;
}

// Fifteen significant digits always survive a double in its normal range.
function isLossyNumber(token: string): boolean {
  const n = Number(token);
  const digits = significantDigits(token);
  return !Number.isFinite(n) || digits > 15 || (digits > 0 && Math.abs(n) < MIN_NORMAL_DOUBLE);
}

/** The digits from the first to the last that is not zero, without the exponent. */
function significantDigits(token: string): number {
  let digits = 0;
  let zeros = 0;
  for (const c of token) {
    if (c === 'e' || c === 'E') break;
    if (c === '0') {
      if (digits > 0) zeros++;
    } else if (c !== '-' && c !== '.') {
      digits += zeros + 1;
      zeros = 0;
    }
  }
  return digits;
}

/** A key as one JSON Pointer reference token ( RFC 6901 ): `~` becomes `~0`, `/` becomes `~1`. */
export function escapeJsonPointer(segment: string | number): string {
  return String(segment).replace(/~/g, '~0').replace(/\//g, '~1');
}

/** A JSON Pointer reference token as the key it names ( RFC 6901 ): `~1` becomes `/`, then `~0` becomes `~`. */
export function unescapeJsonPointer(segment: string): string {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}
