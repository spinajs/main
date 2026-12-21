/**
 * Type guard for native promises.
 *
 * Deliberately strict - NOT duck-typed. Awaitable objects that expose `.then`
 * without being promises ( eg. orm query builders ) must not be detected here:
 * DI and other consumers use this guard to decide whether to await a resolved
 * value, and `.then` on a query builder executes the query. Use `isThenable`
 * when promise-like values from other realms / libraries should match too.
 *
 * @param value - value to test
 * @returns true if `value` is a native `Promise`
 */
export function isPromise(value: any): value is Promise<any> {
  return value instanceof Promise;
}

/**
 * Type guard for promise-like values (thenables) - native promises, promises
 * from other realms or promise libraries, and any awaitable object.
 *
 * NOTE: matches awaitable query builders as well - calling `.then` on those
 * executes them. Use `isPromise` when only native promises should match.
 *
 * @param value - value to test
 * @returns true if `value` exposes a callable `then`
 */
export function isThenable(value: any): value is PromiseLike<any> {
  return !!value && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
}

/**
 * Type guard narrowing away `null` and `undefined`.
 *
 * @param value - value to test
 * @returns true if `value` is neither `null` nor `undefined`
 */
export function isDefined<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined;
}

/**
 * Type guard for functions.
 *
 * @param value - value to test
 * @returns true if `value` is callable
 */
export function isFunction(value: unknown): value is (...args: any[]) => unknown {
  return typeof value === 'function';
}

/**
 * Type guard for strings with at least one character.
 *
 * @param v - value to test
 */
export function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v !== '';
}

/**
 * Type guard for arrays whose every element is a string.
 *
 * @param v - value to test
 * @param options - `nonEmpty: true` also rejects an empty-string element ( an empty array still matches )
 */
export function isStringArray(v: unknown, options?: { nonEmpty?: boolean }): v is string[] {
  if (!Array.isArray(v)) return false;
  const nonEmpty = options?.nonEmpty === true;
  return v.every((x) => typeof x === 'string' && (!nonEmpty || x !== ''));
}

/** Type guard for numbers other than `NaN` and `±Infinity`. */
export function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** `v` when it is a string, otherwise `undefined`. */
export function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/**
 * A finite number from a number or from a numeric string ( surrounding whitespace allowed ), for data that carries
 * numbers either way, eg. MySQL `EXPLAIN FORMAT=JSON`. Anything else, a blank string, `NaN` and `±Infinity` give `undefined`.
 */
export function toFiniteNumber(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** Type guard for safe integers `>= 0`. */
export function isNonNegativeInt(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0;
}

/** Type guard for any non-null object, arrays included ( unlike {@link isPlainObject} ). */
export function isObjectLike(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object';
}

/** `v` when it is a non-empty string, otherwise `undefined`. */
export function asNonEmptyString(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/** `null` for `null` and `undefined`, otherwise `Number(v)` ( a BIGINT column read as a string, say ). */
export function numberOrNull(v: unknown): number | null {
  return v === null || v === undefined ? null : Number(v);
}

/** Type guard for integers from `min` to `max`, both included. */
export function isIntInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}
