/** The most tenants a per-tenant map of this process keeps. */
export const MAX_TENANTS = 10_000;

export const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Sets `key` as the newest entry of `map`; at MAX_TENANTS entries the oldest one leaves. */
export function keep<V>(map: Map<string, V>, key: string, value: V): void {
  // A Map iterates in insertion order: the first key is the entry kept longest ago.
  map.delete(key);
  if (map.size >= MAX_TENANTS) {
    const oldest = map.keys().next();
    if (oldest.done !== true) map.delete(oldest.value);
  }
  map.set(key, value);
}
