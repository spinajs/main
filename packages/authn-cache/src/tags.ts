import { credentialChangeTags } from '@spinajs/authn/bus';
import type { CredentialChange } from '@spinajs/authn/contracts';
import { parsePrincipalKey } from '@spinajs/principal';

export const AUTHN_TAG_PREFIX = 'authn:';

/**
 * The tags one credential change puts on the cache tag bus: authn's own cache tags of the change, under `authn:`.
 * A value cached with `@spinajs/cache` that must not outlive the change carries them.
 */
export function credentialBusTags(change: CredentialChange): string[] {
  return credentialChangeTags(change).map((tag) => AUTHN_TAG_PREFIX + tag);
}

/** The change a tag of credentialBusTags carries; undefined for any other tag. */
export function readCredentialBusTag(tag: string): CredentialChange | undefined {
  if (!tag.startsWith(AUTHN_TAG_PREFIX)) return undefined;
  const body = tag.slice(AUTHN_TAG_PREFIX.length);
  const at = body.indexOf(':');
  if (at < 0) return undefined;
  const kind = body.slice(0, at);
  const rest = body.slice(at + 1);
  // The inverse of credentialTag and identityTag of @spinajs/authn/bus; tags.test pins the round trip.
  if (kind === 'token' || kind === 'key') return rest === '' ? undefined : { kind, id: rest };
  if (kind !== 'identity') return undefined;
  const identity = parsePrincipalKey(rest);
  return identity === undefined ? undefined : { kind: 'identity', identity };
}
