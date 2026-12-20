import { InvalidOperation } from '@spinajs/exceptions';
import { captureReadScope } from '@spinajs/orm';

import { erase, plannedWrites, refuseCallerTransaction, touchedModels } from './erase.js';
import type { EraseOptions, Erasure } from './erase.js';
import { ErasureFailed, PrivacyConfigError } from './errors.js';
import { exportedRows, subjectRows } from './export.js';
import { listenerConnections } from './listener.js';
import type { ErasureReport, ListenerFailure, TenantNotVisited } from './listener.js';
import type { ErasurePlan } from './plan.js';
import type { Row } from './rows.js';
import { scopeOf } from './scope.js';
import type { PersonalDataScope } from './scope.js';

const textOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A global subject whose erasure reaches a schema-mode tenant model, called across tenants: its rows sit in every tenant's schema. */
export function perTenantRoute(scope: PersonalDataScope, e: Pick<Erasure, 'plan' | 'rows'>): boolean {
  return !scope.isTenantModel(e.rows.model(e.plan.subject)) && scope.acrossTenants() && touchedModels(e.plan).some((m) => scope.placed(e.rows.model(m)));
}

export interface TenancySplit {
  /** The models each tenant part writes. */
  readonly tenantModels: ReadonlySet<string>;
  /** The plan restricted to global models: it never reads a tenant model. */
  readonly global: ErasurePlan;
}

/**
 * Refuses the model shapes the route cannot serve, before any read (R1, R2), and splits the plan. Under schema isolation
 * a key held in a global row names a different row in each tenant, so no global row may point into a tenant model the
 * erasure touches; and whether a global outward row is shared would be held in every tenant.
 */
export function splitByTenancy(e: Pick<Erasure, 'plan' | 'graph' | 'rows' | 'subject'>, scope: PersonalDataScope, verb: 'erase' | 'export' = 'erase'): TenancySplit {
  const { plan, graph, rows } = e;
  const isTenant = (model: string): boolean => scope.isTenantModel(rows.model(model));
  const touched = touchedModels(plan);
  const intoTenant = graph.edges.find((edge) => touched.includes(edge.to) && isTenant(edge.to) && !isTenant(edge.from));
  if (intoTenant) {
    const { from, column, to } = intoTenant;
    throw new PrivacyConfigError(`privacy: ${from}.${column} of the global model ${from} names rows of the tenant model ${to}; under schema isolation the same key names a different row in each tenant. Make ${from} a tenant model to ${verb} ${e.subject} across tenants`);
  }
  for (const o of plan.outward.filter((x) => !isTenant(x.model))) {
    const from = [...new Set(graph.edges.filter((edge) => edge.to === o.model && isTenant(edge.from)).map((edge) => edge.from))];
    if (from.length > 0) {
      throw new PrivacyConfigError(`privacy: ${o.model} is a global model that rows of the tenant models ${from.join(', ')} reference; whether the ${o.model} rows of ${e.subject} are shared is held in every tenant. Make ${o.model} a tenant model`);
    }
  }
  const tenantModels = new Set(touched.filter(isTenant));
  const global = (model: string): boolean => !tenantModels.has(model);
  return {
    tenantModels,
    global: { ...plan, steps: plan.steps.filter((s) => global(s.model)), nullify: plan.nullify.filter((n) => global(n.model)), outward: plan.outward.filter((o) => global(o.model)) },
  };
}

/**
 * Every visited tenant's part inside that tenant, then the global part once, in the all-tenants scope. The global part's
 * refusals run first, before any tenant is written: R1 keeps its keys from depending on tenant rows. R1 and R2 also
 * leave no global row reached through a row a tenant part deletes or unlinks, so tenants first is the connection order
 * across the parts. A failed tenant leaves the global part, and so the subject row, for a rerun.
 */
export async function erasePerTenant(e: Erasure, options: EraseOptions, scope: PersonalDataScope): Promise<ErasureReport> {
  const { tenantModels, global } = splitByTenancy(e, scope);
  const globalErasure: Erasure = { ...e, plan: global };
  const { groups } = await plannedWrites(globalErasure);
  const bases = new Set([...tenantModels].map((m) => e.rows.driver(m)));
  // A dry run too, on the tenants' base connections only: inside a tenant tenancy-orm refuses every statement under their transaction.
  refuseCallerTransaction(options.dryRun === true ? bases : new Set([...groups.keys(), ...bases, ...(await listenerConnections())]));

  const parts = new Map<string, ErasureReport>();
  const audit: ListenerFailure[] = [];
  const visit = await scope.eachTenant(async (tenant) => {
    const part: Erasure = { ...e, scope: scopeOf(scope) };
    try {
      parts.set(tenant, await erase(part, options, tenantModels));
    } catch (err) {
      if (err instanceof ErasureFailed) audit.push(...err.audit);
      parts.set(tenant, err instanceof ErasureFailed ? err.report : { subject: e.subject, dryRun: options.dryRun === true, scope: part.scope, steps: [], error: textOf(err) });
      throw err;
    }
  });
  const withParts = (report: ErasureReport): ErasureReport => ({ ...report, tenants: Object.fromEntries(parts), notVisited: visit.notVisited });

  if (visit.failed.length > 0) {
    const failed = visit.failed.map((f) => `${f.tenant} (${textOf(f.error)})`).join(', ');
    const report = withParts({ subject: e.subject, dryRun: options.dryRun === true, scope: e.scope, steps: [] });
    throw new ErasureFailed(`privacy: erasure of ${e.subject} failed in tenants ${failed}; the global steps did not run, rerun it`, report, audit, { cause: visit.failed[0].error });
  }
  try {
    return withParts(await erase(globalErasure, options));
  } catch (err) {
    if (err instanceof ErasureFailed) throw new ErasureFailed(err.message, withParts(err.report), err.audit, { cause: err.cause });
    const report = withParts({ subject: e.subject, dryRun: options.dryRun === true, scope: e.scope, steps: [], error: textOf(err) });
    throw new ErasureFailed(`privacy: the tenant parts of ${e.subject} ran, but its global part failed before any write (${textOf(err)}); rerun it`, report, [], { cause: err });
  }
}

export interface PerTenantRows {
  /** The global rows. */
  readonly models: Record<string, Row[]>;
  readonly tenants: Record<string, Record<string, Row[]>>;
  readonly notVisited: readonly TenantNotVisited[];
}

/**
 * The export of the per-tenant route: inside each tenant the whole plan's keys and the rows of its tenant models, then
 * the global rows across tenants. A failed tenant fails the export: a partial Art. 15 answer is refused.
 */
export async function exportPerTenant(e: Pick<Erasure, 'plan' | 'graph' | 'rows' | 'registry' | 'subject' | 'key'>, scope: PersonalDataScope): Promise<PerTenantRows> {
  const { tenantModels, global } = splitByTenancy(e, scope, 'export');
  const read = (plan: ErasurePlan, only?: ReadonlySet<string>): Promise<Record<string, Row[]>> =>
    captureReadScope().run(async () => exportedRows(e.rows, e.registry, plan, await subjectRows(e.rows, e.graph, plan, e.key), only));
  const parts = new Map<string, Record<string, Row[]>>();
  const visit = await scope.eachTenant(async (tenant) => {
    parts.set(tenant, await read(e.plan, tenantModels));
  });
  if (visit.failed.length > 0) {
    const failed = visit.failed.map((f) => `${f.tenant} (${textOf(f.error)})`).join(', ');
    throw new InvalidOperation(`privacy: export of ${e.subject} failed in tenants ${failed}; a partial answer is refused, rerun it`, visit.failed[0].error);
  }
  return { models: await read(global), tenants: Object.fromEntries(parts), notVisited: visit.notVisited };
}
