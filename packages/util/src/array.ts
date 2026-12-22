type ArrayItemType<T> = T extends (infer U)[] ? U : T;

/**
 * Makes array from single value. If passed value is already array
 * return value
 *
 * @param val val to convert
 * @returns val if array, [] for null / undefined, or [val]
 */
export const toArray = <T>(val: ArrayItemType<T> | ArrayItemType<T>[]): ArrayItemType<T>[] => {
  return global.Array.isArray(val) ? val : val === null || val === undefined ? [] : [val];
};

/**
 * Splits an array into consecutive chunks of at most `size` elements.
 *
 * @param arr - source array ( not mutated )
 * @param size - max chunk length ( an integer >= 1 )
 * @returns array of chunks; empty when `arr` is empty
 * @example
 * chunk([1, 2, 3, 4, 5], 2); // [[1, 2], [3, 4], [5]]
 */
export const chunk = <T>(arr: readonly T[], size: number): T[][] => {
  if (!Number.isInteger(size) || size < 1) {
    throw new Error('chunk size must be >= 1');
  }

  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
};

/**
 * Returns a new array with duplicate values removed, preserving first-seen order.
 * Equality is by `Set` semantics ( `SameValueZero` ).
 *
 * @param arr - source array ( not mutated )
 * @example
 * unique([1, 1, 2, 3, 2]); // [1, 2, 3]
 */
export const unique = <T>(arr: T[]): T[] => Array.from(new Set(arr));

/**
 * Returns a new array with duplicates removed by a derived key, preserving first-seen order.
 * The key-based counterpart to {@link unique} ( equivalent to lodash `uniqBy` ).
 *
 * @param arr - source array ( not mutated )
 * @param keyFn - maps an element to the key used for equality
 * @example
 * uniqueBy([{ id: 1 }, { id: 1 }, { id: 2 }], (o) => o.id); // [{ id: 1 }, { id: 2 }]
 */
export const uniqueBy = <T, K>(arr: T[], keyFn: (item: T) => K): T[] => {
  const seen = new Set<K>();
  const out: T[] = [];
  for (const item of arr) {
    const key = keyFn(item);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
};

/**
 * Groups array elements into a `Map` keyed by the result of `keyFn`, preserving
 * insertion order within each group.
 *
 * @param arr - source array
 * @param keyFn - maps an element ( and its index ) to a group key
 * @returns a `Map` from key to the elements sharing it
 * @example
 * groupBy([1, 2, 3, 4], n => (n % 2 ? 'odd' : 'even'));
 * // Map { 'odd' => [1, 3], 'even' => [2, 4] }
 */
export const groupBy = <T, K>(arr: T[], keyFn: (item: T, index: number) => K): Map<K, T[]> => {
  const out = new Map<K, T[]>();
  arr.forEach((item, index) => {
    const key = keyFn(item, index);
    const bucket = out.get(key);
    if (bucket) {
      bucket.push(item);
    } else {
      out.set(key, [item]);
    }
  });
  return out;
};

const natural = (a: unknown, b: unknown): number => ((a as number) < (b as number) ? -1 : (a as number) > (b as number) ? 1 : 0);

/**
 * Sorts a copy of `items` and drops every element that compares equal ( `0` ) to its predecessor.
 * The default order is `<` / `>`, which is UTF-16 code-unit order for strings; pass
 * `compareCodePoints` for code-point order.
 *
 * @example
 * sortedUnique(['b', 'a', 'b']); // ['a', 'b']
 */
export const sortedUnique = <T>(items: Iterable<T>, compare: (a: T, b: T) => number = natural): T[] => {
  const sorted = Array.from(items).sort(compare);
  return sorted.filter((item, i) => i === 0 || compare(sorted[i - 1], item) !== 0);
};

/**
 * `v` when it is an array, otherwise an empty one: a malformed or absent list contributes nothing.
 *
 * @example
 * arrayOrEmpty(undefined); // []
 */
export function arrayOrEmpty<T>(v: readonly T[] | undefined): readonly T[];
export function arrayOrEmpty(v: unknown): readonly unknown[];
export function arrayOrEmpty(v: unknown): readonly unknown[] {
  return Array.isArray(v) ? v : [];
}

/**
 * The strings of an array ( other elements dropped ); `fallback` ( default `[]` ) when `v` is not an array.
 *
 * @example
 * stringItems(['a', 1, 'b']); // ['a', 'b']
 * stringItems('x', ['*']); // ['*']
 */
export function stringItems(v: unknown): string[];
export function stringItems(v: unknown, fallback: readonly string[]): readonly string[];
export function stringItems(v: unknown, fallback: readonly string[] = []): readonly string[] {
  return Array.isArray(v) ? v.filter((item): item is string => typeof item === 'string') : fallback;
}
