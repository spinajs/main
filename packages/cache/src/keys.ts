import { LazyInject, PerChildInstance } from '@spinajs/di';
import { compareStrings, stableEncode } from '@spinajs/util';
import { sha256 } from '@spinajs/util/crypto';
import { CacheScope } from './contracts.js';

/**
 * The keys of cache entries. A change of what it answers is a change of every stored key. One per container: a child
 * container has scopes of its own.
 */
@PerChildInstance()
export class CacheKeys {
  // Read for every key, so a scope registered after the first use of a cache counts too.
  @LazyInject(Array.chainOf(CacheScope))
  protected Scopes: Promise<CacheScope[]>;

  /**
   * A short key for parts too long or too structured to be a key: a statement and its bindings.
   * Equal parts give equal keys: strings by value, object keys and map and set entries in any order, -0 as 0.
   */
  public hash(parts: readonly unknown[]): string {
    return sha256(stableEncode(parts), 'base64url');
  }

  /**
   * The key of an entry in its store: the cache, the segments of every scope, then `key`. null when a scope says not to
   * cache here. Encoded parts never contain '/', so the first '//' ends the prefix and no name or segment can forge
   * another's. An empty part is written '%', which encodeURIComponent never produces: left empty it would put a '//'
   * inside the prefix.
   */
  public async storeKey(cache: string, key: string): Promise<string | null> {
    const segments = await this.segments();
    if (segments === null) return null;
    return `${[cache, ...segments].map((part) => (part === '' ? '%' : encodeURIComponent(part))).join('/')}//${key}`;
  }

  /**
   * Each scope as its class name, its count and its own segments, so that no two answers give one key, also between
   * processes that register different scopes. Ordered by class name, not by registration.
   */
  private async segments(): Promise<readonly string[] | null> {
    const scopes = [...(await this.Scopes)].sort((a, b) => compareStrings(a.constructor.name, b.constructor.name));
    const segments: string[] = [];
    for (const scope of scopes) {
      const own = scope.segments();
      if (own === null) return null;
      segments.push(scope.constructor.name, String(own.length), ...own);
    }
    return segments;
  }
}
