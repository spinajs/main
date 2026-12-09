import { InvalidOperation } from '@spinajs/exceptions';
import type { ScheduleTenancy } from '../tenancy.js';
import type { ScheduleRunInfo } from './hooks.js';

/** The body of a tenant's run would start outside that tenant, as the tenant source sees the scope. */
export class TenantNotEntered extends InvalidOperation {}

/** Where the body of `run` would start if it started now; undefined when that is the run's own tenant. */
export function tenantNotEntered(tenancy: ScheduleTenancy, run: ScheduleRunInfo): TenantNotEntered | undefined {
  if (run.tenant === undefined) return undefined;
  const inside = tenancy.visibility();
  if (inside.kind === 'tenant' && inside.id === run.tenant.id) return undefined;
  const where = inside.kind === 'tenant' ? `in tenant '${inside.id}'` : `with scope '${inside.kind}'`;
  return new TenantNotEntered(
    `run ${run.runId} of '${run.schedule}' belongs to tenant '${run.tenant.id}' and its body would start ${where}; a ScheduleRunHook did not enter the tenant or left it`,
  );
}
