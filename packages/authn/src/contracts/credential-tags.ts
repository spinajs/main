import type { IdentityRef } from './credentials.js';
import { principalKey } from './principal.js';

/** Starts every tag of this file. */
export const AUTHN_TAG_PREFIX = 'authn:';

/** Every token and key. A cached value that depends on a credential carries it next to the tags of that credential. */
export const ALL_CREDENTIALS_TAG = `${AUTHN_TAG_PREFIX}all`;

/** The tag of one token or key. */
export function credentialTag(kind: 'token' | 'key', id: string): string {
  return `${AUTHN_TAG_PREFIX}${kind}:${id}`;
}

/** The tag of every credential of `identity`. */
export function identityTag(identity: IdentityRef): string {
  return `${AUTHN_TAG_PREFIX}identity:${principalKey(identity)}`;
}
