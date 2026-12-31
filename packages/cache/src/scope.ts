import type { IContainer } from '@spinajs/di';
import { compareStrings } from '@spinajs/util';
import { CacheScope } from './contracts.js';

/**
 * The segments of every CacheScope of the container and its ancestors, each as its class name, its count and its own
 * segments, so that no two answers give one key, also between processes that register different scopes. Ordered by class
 * name, not by registration; null when one says not to cache here.
 */
export async function scopeSegments(container: IContainer): Promise<readonly string[] | null> {
  if (!container.hasRegistered(CacheScope)) return [];
  const scopes = [...(await container.resolve(Array.chainOf(CacheScope)))].sort((a, b) => compareStrings(a.constructor.name, b.constructor.name));
  const segments: string[] = [];
  for (const scope of scopes) {
    const own = scope.segments();
    if (own === null) return null;
    segments.push(scope.constructor.name, String(own.length), ...own);
  }
  return segments;
}
