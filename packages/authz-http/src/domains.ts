import { DI } from '@spinajs/di';
import { AuthzConfigError, AuthzDomains } from '@spinajs/authz';
import type { DecisionAudit } from '@spinajs/authz';

type AuditEntry = Parameters<DecisionAudit['record']>[0];

/** Records an `unscoped` bypass with the domain's DecisionAudit when the domain's `audit.unscoped` is on. Does not wait for the write: it may wait for a transaction the request is in. */
export async function auditUnscoped(domain: string, entry: AuditEntry): Promise<void> {
  const domains = await DI.resolve(AuthzDomains);
  const service = await domains.service(domain);
  // A bypass must not go unaudited.
  if (service.audit === undefined) throw new AuthzConfigError(`@Unscoped needs an AuthzService with audit() in domain '${domain}'`);
  service.audit(entry);
}
