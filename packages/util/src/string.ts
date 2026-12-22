export function trimChar(s: string, char: string) {
  var start = 0,
    end = s.length;

  while (start < end && s[start] === char) ++start;

  while (end > start && s[end - 1] === char) --end;

  return start > 0 || end < s.length ? s.substring(start, end) : s;
};

/**
 * Upper-cases the first character of a string, leaving the rest untouched.
 *
 * @param s - source string
 * @example
 * capitalize('hello'); // 'Hello'
 */
export function capitalize(s: string): string {
  return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}

/**
 * Capitalizes the first character of every whitespace-separated word, preserving the
 * original spacing.
 *
 * @param s - source string
 * @example
 * capitalizeWords('hello brave world'); // 'Hello Brave World'
 */
export function capitalizeWords(s: string): string {
  return s.replace(/\S+/g, (word) => capitalize(word));
}

export interface TruncateOptions {
  /** Count code points instead of UTF-16 code units, so a surrogate pair is never split. */
  codePoints?: boolean;
}

/**
 * Truncates a string to at most `length` characters, appending `suffix` ( default `…` )
 * when it was shortened. The suffix counts toward the final length.
 *
 * @param s - source string
 * @param length - maximum length of the returned string ( including suffix )
 * @param suffix - marker appended when truncated ( default `…` )
 * @param options - `codePoints: true` measures `length` in code points
 * @example
 * truncate('the quick brown fox', 9); // 'the quic…'
 */
export function truncate(s: string, length: number, suffix = '…', options?: TruncateOptions): string {
  if (options?.codePoints) {
    return truncateCodePoints(s, length, suffix);
  }
  if (s.length <= length) {
    return s;
  }
  if (length <= suffix.length) {
    return suffix.slice(0, length);
  }
  return s.slice(0, length - suffix.length) + suffix;
}

function truncateCodePoints(s: string, length: number, suffix: string): string {
  // A code point takes at most 2 units, so a string this short cannot be over the limit.
  if (s.length <= length) {
    return s;
  }
  const points = Array.from(s);
  if (points.length <= length) {
    return s;
  }
  const marker = Array.from(suffix);
  if (length <= marker.length) {
    return marker.slice(0, Math.max(length, 0)).join('');
  }
  return points.slice(0, length - marker.length).join('') + suffix;
}

/**
 * Truncates a string to at most `count` whitespace-separated words, appending `suffix`
 * ( default `…` ) when it was shortened.
 *
 * @param s - source string
 * @param count - maximum number of words to keep
 * @param suffix - marker appended when truncated ( default `…` )
 * @example
 * truncateWords('the quick brown fox jumps', 3); // 'the quick brown…'
 */
export function truncateWords(s: string, count: number, suffix = '…'): string {
  const words = s.split(/\s+/).filter((w) => w.length > 0);
  if (words.length <= count) {
    return s;
  }
  return words.slice(0, count).join(' ') + suffix;
}

/**
 * Returns true when the value is `null`, `undefined`, empty, or only whitespace.
 *
 * @param s - value to test
 * @example
 * isNullOrWhitespace('   '); // true
 * isNullOrWhitespace('x');   // false
 */
export function isNullOrWhitespace(s: string | null | undefined): boolean {
  return s === null || s === undefined || s.trim().length === 0;
}

/**
 * Lower-cases ASCII letters only. `toLowerCase` also folds some non-ASCII letters to ASCII ones
 * ( the Kelvin sign U+212A becomes `k` ), which lets distinct identifiers compare equal.
 */
export function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

/** Escapes `& < > " '` as numeric character references, safe for HTML text and quoted attribute values. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Orders strings by UTF-16 code unit, as `Array.prototype.sort` does without a comparator. */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Surrogates (D800-DFFF) move above E000-FFFF, so UTF-16 units sort in code point order.
const codePointRank = (c: number): number => (c >= 0xe000 ? c - 0x800 : c >= 0xd800 ? c + 0x2000 : c);

/**
 * Orders strings by Unicode code point, the order of UTF-8 bytes and of most databases' binary collations.
 * It differs from {@link compareStrings} only for characters above U+FFFF against U+E000-U+FFFF.
 */
export function compareCodePoints(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca !== cb) return codePointRank(ca) - codePointRank(cb);
  }
  return a.length - b.length;
}

/**
 * A value for an error message: strings JSON-quoted, anything else through `String`.
 * Never throws, also for a symbol or an object without `toString`.
 *
 * @example
 * `unknown role ${quote(name)}`; // unknown role "admin
"
 */
export function quote(v: unknown): string {
  try {
    return typeof v === 'string' ? JSON.stringify(v) : String(v);
  } catch {
    return Object.prototype.toString.call(v);
  }
}

const DESCRIBE_MAX = 64;

/**
 * A short description of an unknown value for an error message that must not echo a large or hostile input:
 * strings quoted and cut to 64 code points, arrays as `array(length)`, objects by class name. Never throws and
 * never runs a getter or `toString` of the value.
 *
 * @example
 * describeValue({ a: 1 }); // 'object'
 * describeValue(new Map()); // 'Map'
 * describeValue([1, 2]); // 'array(2)'
 */
export function describeValue(v: unknown): string {
  switch (typeof v) {
    case 'string':
      return JSON.stringify(truncate(v, DESCRIBE_MAX, '…', { codePoints: true }));
    case 'bigint':
      return `${v}n`;
    case 'symbol':
      return 'symbol';
    case 'function':
      return 'function';
    case 'object':
      return v === null ? 'null' : describeObject(v);
    default:
      return String(v);
  }
}

function describeObject(v: object): string {
  try {
    if (Array.isArray(v)) return `array(${v.length})`;
    const proto: unknown = Object.getPrototypeOf(v);
    if (proto === null || proto === Object.prototype) return 'object';
    const ctor: unknown = Object.getOwnPropertyDescriptor(proto, 'constructor')?.value;
    const name: unknown = typeof ctor === 'function' ? Object.getOwnPropertyDescriptor(ctor, 'name')?.value : undefined;
    return typeof name === 'string' && name !== '' ? name : 'object';
  } catch {
    return 'object';
  }
}

/** The percent-decoded text, or `s` itself when it is not valid percent-encoding. */
export function safeDecodeURIComponent(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Escapes the regular expression metacharacters of `s`, and `/`, so it matches itself literally. */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** `application/x-www-form-urlencoded` form of one value ( a space is `+` ), as OAuth client credentials need it ( RFC 6749 §2.3.1 ). */
export function formUrlEncode(s: string): string {
  return new URLSearchParams({ v: s }).toString().slice(2);
}

/** Whether `name` equals one of `patterns`, or starts with the part before a trailing `*` of one. */
export function matchesNamePattern(patterns: readonly string[], name: string): boolean {
  return patterns.some((pattern) => (pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name));
}

/** A row id as text: a string as is, a safe integer or a bigint in decimal; `undefined` for anything else ( a float, `null`, an object ). */
export function idText(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isSafeInteger(v) ? String(v) : undefined;
  if (typeof v === 'bigint') return v.toString();
  return undefined;
}

/**
 * `err` itself when no secret is non-empty. Otherwise a new `Error` with the same name and its message and name
 * redacted ( each non-empty secret, raw and URI-encoded, longest first, replaced by `mask` ), and no cause: the
 * original's stack, cause and own fields may hold a secret too.
 */
export function redactError<T>(err: T, secrets: readonly string[] | undefined, mask = '[redacted]'): T | Error {
  const forms = [...new Set((secrets ?? []).filter((s) => s !== '').flatMap((s) => [s, encodeURIComponent(s)]))].sort((a, b) => b.length - a.length);
  if (forms.length === 0) return err;
  const redact = (text: string): string => forms.reduce((t, s) => t.split(s).join(mask), text);
  const e = new Error(redact(err instanceof Error ? err.message : String(err)));
  e.name = redact(err instanceof Error ? err.name : 'Error');
  return e;
}
