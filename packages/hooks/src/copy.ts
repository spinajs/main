import { defineOwn, isObjectLike, isValidDate } from '@spinajs/util';

/**
 * What a hook gets of `value`: plain objects, arrays, Dates, Maps and Sets are copied all the way down, so a write in
 * place reaches neither the action nor its caller; with `freeze` the write throws. A class instance (a model, a Buffer)
 * and a function are passed as they are, as a copy would lose the prototype. So is data that is frozen all the way down,
 * and without `freeze` any frozen object, whose children are not looked at: freeze the value of a mutable key all the
 * way down to let a hook replace it only.
 *
 * Not util's frozenCopy, which makes plain objects of class instances and Maps and cuts what is nested deeper than 16
 * levels, nor structuredClone, which loses prototypes and refuses a value that holds a function.
 */
export function copyForHooks<T>(value: T, freeze: boolean): T {
  return copied(value, freeze, new Map()) as T;
}

/** `seen` gives a cycle, and an object reached twice, one copy. */
function copied(value: unknown, freeze: boolean, seen: Map<object, unknown>): unknown {
  if (!isObjectLike(value)) return value;
  if (seen.has(value)) return seen.get(value);
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === Array.prototype || proto === null ? copiedPlain(value, proto, freeze, seen) : copiedBuiltIn(value, proto, freeze, seen);
}

function copiedPlain(value: object, proto: object | null, freeze: boolean, seen: Map<object, unknown>): object {
  // authz freezes the command a hook may replace and knows it by identity
  if (!freeze && Object.isFrozen(value)) return value;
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

/** The prototype is compared, not `instanceof`: a subclass is a class instance and passes as it is. */
function copiedBuiltIn(value: object, proto: unknown, freeze: boolean, seen: Map<object, unknown>): object {
  if (proto === Date.prototype && isValidDate(value)) return new Date(value.getTime());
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
