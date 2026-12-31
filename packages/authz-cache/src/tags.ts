import { DOMAIN_NAME_PATTERN, changeTagsField, invalidationTags, isValidField } from '@spinajs/authz';
import type { AuthzChange } from '@spinajs/authz';

const DOMAIN_NAME = new RegExp(DOMAIN_NAME_PATTERN);
const CHANGE = 'change:';

const AUTHZ_TAG_PREFIX = 'authz:';

/** The domain part of a change without a domain, or with one that is not a domain name: it concerns every domain. */
const EVERY_DOMAIN = '*';

const domainPart = (domain: string | undefined): string => (domain !== undefined && DOMAIN_NAME.test(domain) ? domain : EVERY_DOMAIN);

/** The message bus tag that carries one tag of a change of `domain`; the other processes rebuild the change from it. */
export function authzChangeTag(domain: string | undefined, tag: string): string {
  return `${AUTHZ_TAG_PREFIX}${domainPart(domain)}:${CHANGE}${tag}`;
}

/**
 * The message bus tag of a decision tag of `domain` (an output of `invalidationTags`); a change of `domain` sends it. A value
 * cached with `@spinajs/cache` that depends on the decisions of domain `d` carries `authzDecisionTag(L, t)` for every `L` of
 * `AuthzDomains.lineage(d)` and for `undefined`: a change of an ancestor domain, or one without a domain, concerns `d` too.
 */
export function authzDecisionTag(domain: string | undefined, tag: string): string {
  return `${AUTHZ_TAG_PREFIX}${domainPart(domain)}:${tag}`;
}

export interface AuthzChangeTag {
  readonly domain: string | undefined;
  readonly tag: string;
}

/** The domain and the change tag of a tag written by authzChangeTag; undefined for any other tag, a decision tag included. */
export function readAuthzChangeTag(tag: string): AuthzChangeTag | undefined {
  if (!tag.startsWith(AUTHZ_TAG_PREFIX)) return undefined;
  const rest = tag.slice(AUTHZ_TAG_PREFIX.length);
  // A domain name never contains ':' (DOMAIN_NAME_PATTERN), so the domain ends at the first one.
  const end = rest.indexOf(':');
  if (end < 0) return undefined;
  const domain = rest.slice(0, end);
  if (domain !== EVERY_DOMAIN && !DOMAIN_NAME.test(domain)) return undefined;
  const body = rest.slice(end + 1);
  if (!body.startsWith(CHANGE)) return undefined;
  return { domain: domain === EVERY_DOMAIN ? undefined : domain, tag: body.slice(CHANGE.length) };
}

/** Every tag one change puts on the message bus: its own tags, then their decision tags. */
export function changeBusTags(change: Pick<AuthzChange, 'domain' | 'tags'>): string[] {
  // A change past the caps concerns everything: dropping tags would keep a revoked right in the other processes.
  const tags: readonly string[] = isValidField(changeTagsField, change.tags) ? change.tags : ['*'];
  return [...tags.map((tag) => authzChangeTag(change.domain, tag)), ...invalidationTags(tags).map((tag) => authzDecisionTag(change.domain, tag))];
}
