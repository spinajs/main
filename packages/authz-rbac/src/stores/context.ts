import { AuthzConfigError, AuthzDomains, ROOT_DOMAIN } from '@spinajs/authz';
import type { IContainer } from '@spinajs/di';

export { recordDriver, requireTransaction } from '@spinajs/authz-orm/records';

/**
 * The authz domain a store resolved in `container` serves: the nearest domain container on the
 * way to the root; root before the host created the domain registry, so a store never instantiates it.
 * A container outside every domain is an AuthzConfigError: a guess would bump the wrong domain's version.
 */
export function storeDomain(container: IContainer): string {
  if (!container.isResolved(AuthzDomains)) return ROOT_DOMAIN;

  const domains = container.get(AuthzDomains) as AuthzDomains;
  for (let c: IContainer | undefined = container; c; c = c.Parent) {
    const id = domains.describe(c);
    if (id) return id.name;
  }

  throw new AuthzConfigError('a store container is not inside any authz domain (AuthzDomains.describe() places none of its ancestors)');
}
