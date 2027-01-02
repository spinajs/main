import { dateTimeOf } from './brand.js';
import { isObjectLike } from './types.js';

/**
 * Type guard for non-null objects that are not arrays. Class instances match too.
 *
 * @param v - value to test
 */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** `v` when it passes {@link isPlainObject}, otherwise `undefined`; reads optional fields of untyped data ( parsed JSON ) in one chain. */
export function asPlainObject(v: unknown): Record<string, unknown> | undefined {
  return isPlainObject(v) ? v : undefined;
}

/**
 * Freezes `v` and everything reachable through its own enumerable properties, in place, including the children of nodes that are already frozen. Buffers and typed arrays are left mutable, as `Object.freeze` refuses them.
 *
 * @param v - value to freeze
 * @param options - `skipDates: true` leaves `Date`s ( and their own properties ) unfrozen; freezing a Date does not stop `setTime` anyway
 * @returns `v`
 */
export function deepFreeze<T>(v: T, options?: { skipDates?: boolean }): Readonly<T> {
  freezeAll(v, new WeakSet(), options?.skipDates === true);
  return v;
}

function freezeAll(v: unknown, seen: WeakSet<object>, skipDates: boolean): void {
  if (v === null || typeof v !== 'object' || ArrayBuffer.isView(v) || seen.has(v)) return;
  if (skipDates && dateTimeOf(v) !== undefined) return;
  seen.add(v);
  Object.freeze(v);
  for (const x of Object.values(v)) freezeAll(x, seen, skipDates);
}

/**
 * Deep clone of `v` that is frozen, for plain data: arrays, `Date`s and the own enumerable properties of any other object. A `Map`, `Set`, typed array or class instance becomes a plain object of its own enumerable properties (a `Map` or `Set` becomes `{}`), so the `Readonly<T>` type holds for plain data only.
 *
 * `Date`s are cloned and their setters throw, as a frozen `Date` can still be changed with `setTime`. This blocks accidental mutation only: `Date.prototype.setTime.call` still bypasses it.
 *
 * @param v - value to copy
 * @param maxDepth - values nested deeper than this become `undefined`
 */
export function frozenCopy<T>(v: T, maxDepth = 16): Readonly<T> {
  return copyFrozen(v, maxDepth, 0) as Readonly<T>;
}

const DATE_SETTERS = Object.getOwnPropertyNames(Date.prototype).filter((n) => n.startsWith('set'));

function immutableDate(time: number): Date {
  const d = new Date(time);
  for (const name of DATE_SETTERS) {
    Object.defineProperty(d, name, {
      value: () => {
        throw new TypeError('Cannot modify a frozen Date');
      },
    });
  }
  return Object.freeze(d);
}

function copyFrozen(v: unknown, maxDepth: number, depth: number): unknown {
  if (depth > maxDepth) return undefined;
  if (v instanceof Date) return immutableDate(v.getTime());
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return Object.freeze(v.map((x) => copyFrozen(x, maxDepth, depth + 1)));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = copyFrozen(x, maxDepth, depth + 1);
  return Object.freeze(out);
}

/**
 * A copy of the plain data in `value`: plain objects, arrays, `Date`s, `Map`s and `Set`s all the way down, cycles
 * included. A class instance ( an ORM model, a Buffer ) and a function are shared with `value`, as a copy would lose the
 * prototype. For data that holds neither, use `structuredClone`; {@link frozenCopy} flattens both to plain objects.
 *
 * @param value - value to copy
 * @param options - `freeze: true` freezes the copied objects and arrays, and returns data that is frozen all the way
 * down as it is. `Date`s, `Map`s and `Set`s stay writable, as `Object.freeze` does not stop their setters
 * @example
 * deepCopy({ roles: ['user'], owner: user }, { freeze: true }); // roles copied and frozen, the same `user`
 */
export function deepCopy<T>(value: T, options?: { freeze?: boolean }): T {
  return copied(value, options?.freeze === true, new Map()) as T;
}

/** `seen` gives a cycle, and an object reached twice, one copy. */
function copied(value: unknown, freeze: boolean, seen: Map<object, unknown>): unknown {
  if (!isObjectLike(value)) return value;
  if (seen.has(value)) return seen.get(value);
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === Array.prototype || proto === null ? copiedPlain(value, proto, freeze, seen) : copiedBuiltIn(value, proto, freeze, seen);
}

function copiedPlain(value: object, proto: object | null, freeze: boolean, seen: Map<object, unknown>): object {
  const copy = (Array.isArray(value) ? [] : Object.create(proto)) as object;
  seen.set(value, copy);
  let same = freeze && Object.isFrozen(value);
  const copyOf = (own: unknown): unknown => {
    const theirs = copied(own, freeze, seen);
    same &&= theirs === own;
    return theirs;
  };
  // defineOwn is for a `__proto__` key; on the elements of a long list it is slow
  if (Array.isArray(copy)) for (const own of value as unknown[]) copy.push(copyOf(own));
  else for (const [key, own] of Object.entries(value)) defineOwn(copy, key, copyOf(own));
  if (!same) return freeze ? Object.freeze(copy) : copy;
  seen.set(value, value);
  return value;
}

/** The prototype is compared, not `instanceof`: a subclass is a class instance and is shared. */
function copiedBuiltIn(value: object, proto: unknown, freeze: boolean, seen: Map<object, unknown>): object {
  if (proto === Date.prototype) {
    const time = dateTimeOf(value);
    if (time === undefined) return value;
    const date = new Date(time);
    seen.set(value, date);
    return date;
  }
  if (proto === Map.prototype) {
    const map = new Map<unknown, unknown>();
    seen.set(value, map);
    for (const [key, own] of value as Map<unknown, unknown>) map.set(key, copied(own, freeze, seen));
    return map;
  }
  if (proto === Set.prototype) {
    const set = new Set<unknown>();
    seen.set(value, set);
    for (const own of value as Set<unknown>) set.add(copied(own, freeze, seen));
    return set;
  }
  return value;
}

type Obj = Record<string, unknown>;

/** Type guard for objects whose prototype is `Object.prototype` or `null`: no arrays, no class instances. */
export function isStrictPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Keys that reach or replace a prototype when assigned or read through a path. */
export const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);

export function isUnsafeKey(key: PropertyKey): boolean {
  return typeof key === 'string' && UNSAFE_KEYS.has(key);
}

/** Sets an own enumerable, writable data property. Unlike assignment it never runs an inherited setter, so `__proto__` becomes a plain key. */
export function defineOwn(target: object, key: PropertyKey, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * Reads a dotted path ( or a list of segments ) over own properties only. Inherited members, a non-object on the way
 * and any {@link UNSAFE_KEYS} segment read as `undefined`.
 *
 * @example
 * getOwnPath({ a: { b: 1 } }, 'a.b'); // 1
 * getOwnPath({}, 'constructor.name'); // undefined
 */
export function getOwnPath(from: unknown, path: string | readonly string[]): unknown {
  let v = from;
  for (const segment of typeof path === 'string' ? path.split('.') : path) {
    if (UNSAFE_KEYS.has(segment) || v === null || typeof v !== 'object' || !Object.hasOwn(v, segment)) return undefined;
    v = (v as Obj)[segment];
  }
  return v;
}

/**
 * The first own key at any depth of `value` ( objects and arrays ) that is one of {@link UNSAFE_KEYS}; `undefined` when
 * it holds none. A value reached twice is walked once.
 *
 * @example
 * unsafeKeyIn(JSON.parse('{"a":{"__proto__":{}}}')); // '__proto__'
 */
export function unsafeKeyIn(value: unknown): string | undefined {
  return findUnsafeKey(value, new Set());
}

function findUnsafeKey(value: unknown, seen: Set<object>): string | undefined {
  if (value === null || typeof value !== 'object' || seen.has(value)) return undefined;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    const found = UNSAFE_KEYS.has(key) ? key : findUnsafeKey(child, seen);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Whether the segments `prefix` lead `path` ( equal lists count ). */
export function isPathPrefix(prefix: readonly string[], path: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((segment, i) => segment === path[i]);
}

/**
 * A copy of `from` with `value` at `path` ( a dotted string or a list of segments ). Each object on the way is copied; a
 * value on the way that is not an {@link isPlainObject} ( null, a scalar, an array ) is replaced by `{}`; nothing beside
 * the path is copied. Keys are set with {@link defineOwn}. `from` never changes.
 *
 * @throws TypeError for an empty path or a segment in {@link UNSAFE_KEYS}
 * @example
 * withOwnPath({ mail: { port: 25 } }, 'mail.port', 587); // { mail: { port: 587 } }
 * withOwnPath({}, ['mail.from'], 'a@x'); // { 'mail.from': 'a@x' }
 */
export function withOwnPath<T extends object>(from: T, path: string | readonly string[], value: unknown): T {
  return setIn(from, pathSegments('withOwnPath', path), 0, value) as T;
}

function setIn(from: object, segments: readonly string[], i: number, value: unknown): Obj {
  const key = segments[i];
  const out: Obj = { ...from };
  if (i === segments.length - 1) {
    defineOwn(out, key, value);
    return out;
  }
  const child = Object.hasOwn(from, key) ? (from as Obj)[key] : undefined;
  defineOwn(out, key, setIn(isPlainObject(child) ? child : {}, segments, i + 1, value));
  return out;
}

/**
 * A copy of `from` without the value at `path` ( a dotted string or a list of segments ). Only the objects on the way are
 * copied; a path that is not there, or that crosses a value that is not an {@link isPlainObject}, gives a shallow copy of
 * `from`. `from` never changes.
 *
 * @throws TypeError for an empty path or a segment in {@link UNSAFE_KEYS}
 * @example
 * withoutOwnPath({ mail: { port: 25, host: 'x' } }, 'mail.port'); // { mail: { host: 'x' } }
 */
export function withoutOwnPath<T extends object>(from: T, path: string | readonly string[]): T {
  return (removeIn(from, pathSegments('withoutOwnPath', path), 0) ?? { ...from }) as T;
}

/** `undefined` when nothing is there to remove. */
function removeIn(from: object, segments: readonly string[], i: number): Obj | undefined {
  const key = segments[i];
  if (!Object.hasOwn(from, key)) return undefined;
  const out: Obj = { ...from };
  if (i === segments.length - 1) {
    Reflect.deleteProperty(out, key);
    return out;
  }
  const child = (from as Obj)[key];
  const removed = isPlainObject(child) ? removeIn(child, segments, i + 1) : undefined;
  if (removed === undefined) return undefined;
  defineOwn(out, key, removed);
  return out;
}

function pathSegments(caller: string, path: string | readonly string[]): readonly string[] {
  const segments = typeof path === 'string' ? (path === '' ? [] : path.split('.')) : path;
  if (segments.length === 0) throw new TypeError(`${caller}: the path is empty`);
  const unsafe = segments.find((s) => UNSAFE_KEYS.has(s));
  if (unsafe !== undefined) throw new TypeError(`${caller}: the path ${segments.join('.')} holds the unsafe segment ${unsafe}`);
  return segments;
}

/** A shallow copy without the own enumerable keys whose value is `undefined`, so `'key' in copy` sees only what was set. */
export function omitUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
