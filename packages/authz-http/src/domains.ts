import { DI } from '@spinajs/di';
import { AuthzConfigError, AuthzDomains, readDomainConfig } from '@spinajs/authz';
import type { DecisionAudit, DefaultAuthzDomains, DomainConfig } from '@spinajs/authz';

/** `domain`'s configuration as its service booted with it; before that boot, merged from `authz`, the caller's `authz` section. */
export function domainConfig(authz: unknown, domains: DefaultAuthzDomains, domain: string): DomainConfig {
  return domains.resolved(domain) ? domains.config(domain) : readDomainConfig(authz, domains.lineage(domain));
}

type AuditEntry = Parameters<DecisionAudit['record']>[0];

/** Records an `unscoped` bypass with the domain's DecisionAudit when the domain's `audit.unscoped` is on. Does not wait for the write: it may wait for a transaction the request is in. */
export async function auditUnscoped(domain: string, entry: AuditEntry): Promise<void> {
  const domains = await DI.resolve(AuthzDomains);
  const service = await domains.service(domain);
  // A bypass must not go unaudited.
  if (service.audit === undefined) throw new AuthzConfigError(`@Unscoped needs an AuthzService with audit() in domain '${domain}'`);
  service.audit(entry);
}
