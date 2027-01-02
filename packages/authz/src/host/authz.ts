import { DI } from '@spinajs/di';
import { quote as q } from '@spinajs/util';

import { AuthzConfigError } from '../contracts/errors.js';
import { AuthzDomains, ROOT_DOMAIN } from '../contracts/service.js';
import type { AuthzService } from '../contracts/service.js';

/** The booted AuthzService of a domain, for code where nothing is injected. Synchronous: it never boots one. */
export function authz(domain: string = ROOT_DOMAIN): AuthzService {
  const service = DI.RootContainer.get(AuthzDomains)?.resolved(domain);
  if (!service) throw new AuthzConfigError(`authz(${q(domain)}): the AuthzService of domain ${q(domain)} is not resolved; await AuthzDomains.service(${q(domain)}) first`);
  return service;
}
