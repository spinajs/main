import type { CredentialChange } from '../contracts/credential-bus.js';
import { credentialTag, identityTag } from '../contracts/credential-tags.js';

/** The tags a cache invalidates for `change`; none for `all`, which a cache answers by dropping every entry. */
export function credentialChangeTags(change: CredentialChange): string[] {
  if (change.kind === 'all') {
    return [];
  }
  return change.kind === 'identity' ? [identityTag(change.identity)] : [credentialTag(change.kind, change.id)];
}
