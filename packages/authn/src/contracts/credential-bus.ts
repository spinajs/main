import type { IdentityRef } from './credentials.js';

/**
 * A credential that changed: a revoked token or key, an identity whose status or credentials changed, or `all`: changes
 * may have been missed, so a cache drops every entry. `all` has no cache tag.
 */
export type CredentialChange = { readonly kind: 'token' | 'key'; readonly id: string } | { readonly kind: 'identity'; readonly identity: IdentityRef } | { readonly kind: 'all' };

/**
 * Tells credential caches that a credential changed, so they evict it before their TTL runs out. The default bus only
 * reaches the current process; other processes rely on the cache TTL (D9).
 */
export abstract class CredentialChangeBus {
  abstract publish(change: CredentialChange): Promise<void>;

  /** Returns the unsubscribe function. `listener` may be called more than once for one change. */
  abstract subscribe(listener: (change: CredentialChange) => void): () => void;
}
