/** `value` as it is unless it is a list; an element whose key is `undefined` is left out. */
export function toMap<T>(value: unknown, mapFunc: (x: T) => string | undefined) {
  if (!Array.isArray(value)) {
    return value;
  }
  const map = new Map<string, unknown>();
  for (const v of value as T[]) {
    const key = mapFunc(v);
    if (key !== undefined) {
      map.set(key, v);
    }
  }
  return map;
}
