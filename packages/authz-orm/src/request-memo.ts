import { requestScope } from '@spinajs/authz';

class Settled<T> {
  constructor(readonly value: T) {}
}

/**
 * The answer of `load`, kept under `key` for the request (outside a request store nothing is kept); a rejection is not
 * kept. Only a settled answer is shared: a caller inside a savepoint that awaited another caller's read still in flight
 * would wait for a statement queued behind that savepoint, so calls that overlap read each.
 */
export async function memo<T>(key: string, load: () => Promise<T>): Promise<T> {
  const { cache } = requestScope();
  const kept = `authz-orm:${key}`;
  const hit = cache.get(kept);
  if (hit instanceof Settled) return hit.value as T;
  const value = await load();
  cache.set(kept, new Settled(value));
  return value;
}
