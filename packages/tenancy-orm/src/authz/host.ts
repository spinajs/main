import { AuthzDomains, AuthzService, ROOT_DOMAIN } from '@spinajs/authz';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

/** The domain authz-orm keeps the ancestors in (`authz.orm.domain`, default root): the tenant parents live there. */
function ormDomain(): string {
  const domain = DI.get(Configuration)?.get<unknown>(['authz', 'orm', 'domain']);
  return typeof domain === 'string' && domain !== '' ? domain : ROOT_DOMAIN;
}

export async function tenancyAuthz(): Promise<AuthzService> {
  const domain = ormDomain();
  if (domain === ROOT_DOMAIN) return await DI.resolve<AuthzService>(AuthzService);
  return (await DI.resolve(AuthzDomains)).service(domain);
}

export async function tenancyAuthzContainer(): Promise<IContainer> {
  const domain = ormDomain();
  return domain === ROOT_DOMAIN ? DI.RootContainer : (await DI.resolve(AuthzDomains)).container(domain);
}
