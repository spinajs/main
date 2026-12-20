import { Config } from '@spinajs/configuration';
import { DI, Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Log } from '@spinajs/log-common';
import { Orm, captureReadScope } from '@spinajs/orm';

import { erase, refusals, tellErased, touchedModels } from './erase.js';
import type { EraseOptions } from './erase.js';
import { PrivacyConfigError } from './errors.js';
import { contributions, exportedRows, subjectRows } from './export.js';
import type { SubjectExport, SubjectRef } from './export.js';
import { graphFromOrm } from './graph.js';
import type { RelationGraph } from './graph.js';
import { tellPrivacyListeners } from './listener.js';
import { erasePerTenant, exportPerTenant, perTenantRoute } from './per-tenant.js';
import { cascadePlan } from './plan.js';
import type { ErasureReport } from './listener.js';
import type { ErasurePlan, PersonalModels } from './plan.js';
import { PersonalDataRegistry, dataSubjectKey, subjectErased } from './registry.js';
import { ModelRows } from './rows.js';
import { describedScope as described, PersonalDataScope, scopeOf, tenantScopeCheck } from './scope.js';

/**
 * Export and erasure of a data subject's rows. A privileged operation: it reads through the capture read scope, past
 * the authorization filters of the ORM, so expose it only behind an access check of your own.
 */
export abstract class PrivacyService {
  /**
   * The plan from the columns known now. It does not await PersonalDataScope.ready(): in a fresh process await that
   * first, or a schema-mode model's key may be listed as blocked (unknown-nullability) while erase() erases it.
   */
  public abstract plan(subjectType: string): ErasurePlan;
  public abstract export(subject: SubjectRef): Promise<SubjectExport>;
  public abstract erase(subject: SubjectRef, options?: EraseOptions): Promise<ErasureReport>;
  /**
   * Tells the `erased` listeners again with the committed steps of `report` (from ErasureFailed.report): the operator's
   * retry after an audit failure. Refused outside the tenant scope the report was made in, for a dry run, and when the
   * subject's own step did not commit: those erasures are rerun, not replayed.
   */
  public abstract forgetAudit(report: ErasureReport): Promise<ErasureReport>;
}

function refuseOtherScope(report: ErasureReport): void {
  const scope = scopeOf(DI.resolve(PersonalDataScope));
  if (scope.tenant !== report.scope.tenant || scope.acrossTenants !== report.scope.acrossTenants) {
    throw new PrivacyConfigError(`privacy: the report of ${report.subject} was made ${described(report.scope)} and is replayed ${described(scope)}; replay it in the scope it was made in`);
  }
}

const committed = (report: ErasureReport): boolean => report.steps.some((s) => s.committed);

/**
 * The key of `report.subject` in its subject's written step: an edited or hand-written report may name one person and
 * carry another's step. A subject model without personal columns writes no step of its own, so it has no key to hold.
 */
function subjectKeyed(registry: PersonalDataRegistry, report: ErasureReport): { readonly keyed: boolean; readonly id: string } {
  const spec = registry.subject(report.subject.split(':')[0]);
  const id = report.subject.slice(spec.type.length + 1);
  if (registry.personal(spec.model) === undefined) return { keyed: true, id };
  return { keyed: report.steps.some((s) => s.model === spec.id && (s.action === 'blank' || s.action === 'delete') && s.committed && s.keys?.includes(id) === true), id };
}

export function personalModelsOf(registry: PersonalDataRegistry): PersonalModels {
  return {
    subjects: new Set(registry.subjects().map((s) => s.id)),
    personal: new Map(registry.personalModels().map((p) => [p.id, { erase: p.erase, columns: p.columns.map((c) => c.column) }])),
  };
}

@Singleton()
@Injectable(PrivacyService)
export class DefaultPrivacyService extends PrivacyService {
  @Config('privacy.erase.chunk', { defaultValue: 500 })
  protected chunk: number;

  private logger: Log | undefined;

  protected get log(): Log {
    return (this.logger ??= DI.resolve(Log, ['privacy']));
  }

  protected planned(subjectType: string): { readonly plan: ErasurePlan; readonly graph: RelationGraph; readonly registry: PersonalDataRegistry; readonly rows: ModelRows } {
    const registry = DI.get(PersonalDataRegistry);
    const orm = DI.get(Orm);
    if (!registry || !orm) throw new InvalidOperation('privacy: the ORM and PersonalDataRegistry are not resolved yet; resolve PersonalDataRegistry once at boot');
    const subject = registry.subject(subjectType);
    const rows = new ModelRows(orm, this.chunk);
    const graph = graphFromOrm(rows.models());
    return { plan: cascadePlan(graph, subject.id, personalModelsOf(registry)), graph, registry, rows };
  }

  public plan(subjectType: string): ErasurePlan {
    return this.planned(subjectType).plan;
  }

  /** Refusals 1e and 1f, and the global models a tenant-model subject reaches: erase writes them, export reads its steps. */
  protected checkScope(verb: 'erase' | 'export', key: string, plan: ErasurePlan, rows: ModelRows, written: readonly string[]): PersonalDataScope {
    const scope = DI.resolve(PersonalDataScope);
    const scoped = (id: string) => ({ id, model: rows.model(id) });
    tenantScopeCheck(scope, verb, key, scoped(plan.subject), written.map(scoped), (verb === 'erase' ? written : plan.steps.map((s) => s.model)).filter((id) => id !== plan.subject).map(scoped));
    return scope;
  }

  public async export(subject: SubjectRef): Promise<SubjectExport> {
    await DI.resolve(PersonalDataRegistry);
    await DI.resolve(PersonalDataScope).ready();
    const { plan, graph, registry, rows } = this.planned(subject.type);
    const key = dataSubjectKey(registry.subject(subject.type).type, subject.id);
    const scope = this.checkScope('export', key, plan, rows, [...plan.steps.map((s) => s.model), ...plan.outward.map((o) => o.model)]);
    const placed = perTenantRoute(scope, { plan, rows }) ? await exportPerTenant({ plan, graph, rows, registry, subject: key, key: subject.id }, scope) : undefined;
    const models = placed?.models ?? (await captureReadScope().run(async () => exportedRows(rows, registry, plan, await subjectRows(rows, graph, plan, subject.id))));
    const extra = await contributions(key);
    const count = (byModel: Record<string, readonly unknown[]>): number => Object.values(byModel).reduce((n, list) => n + list.length, 0);
    await tellPrivacyListeners({ type: 'exported', subject: key, rows: count(models) + Object.values(placed?.tenants ?? {}).reduce((n, part) => n + count(part), 0) }, this.log);
    return { subject: key, generatedAt: new Date().toISOString(), models, extra, ...(placed ? { tenants: placed.tenants, notVisited: placed.notVisited } : {}) };
  }

  public async erase(subject: SubjectRef, options: EraseOptions = {}): Promise<ErasureReport> {
    await DI.resolve(PersonalDataRegistry);
    await DI.resolve(PersonalDataScope).ready();
    const { plan, graph, registry, rows } = this.planned(subject.type);
    const key = dataSubjectKey(registry.subject(subject.type).type, subject.id);
    const scope = this.checkScope('erase', key, plan, rows, touchedModels(plan));
    const erasure = { rows, registry, graph, plan, subject: key, key: subject.id, scope: scopeOf(scope), log: this.log };
    await refusals(erasure, options);
    return perTenantRoute(scope, erasure) ? erasePerTenant(erasure, options, scope) : erase(erasure, options);
  }

  public async forgetAudit(report: ErasureReport): Promise<ErasureReport> {
    // A report read back from JSON (the CLI's --report file) may lack what the type promises.
    const replayed: Partial<ErasureReport> = report;
    if (replayed.scope === undefined) throw new PrivacyConfigError(`privacy: the report of ${report.subject} has no scope; replay a report erase() returned`);
    // The per-tenant route: each tenant part inside its tenant, then the global part, told without the tenant parts.
    const { tenants, notVisited, ...global } = report;
    // The subject's step is in the global part: checked here, before any tenant part is replayed.
    if (global.dryRun) throw new PrivacyConfigError(`privacy: the report of ${report.subject} is a dry run; rerun the erasure without dryRun instead of replaying it`);
    const registry = await DI.resolve(PersonalDataRegistry);
    if (!subjectErased(registry, global)) {
      throw new PrivacyConfigError(`privacy: the subject's step in the report of ${report.subject} did not commit, so the subject's rows still exist; rerun the erasure instead of replaying it`);
    }
    const { keyed, id } = subjectKeyed(registry, global);
    if (!keyed) {
      throw new PrivacyConfigError(`privacy: the subject's step in the report of ${report.subject} did not write the row ${id}; replay the report erase() returned for ${report.subject}, erased with the key as stored`);
    }
    if (tenants === undefined) return this.replay(report);

    refuseOtherScope(global);
    const parts = new Map<string, ErasureReport>();
    const tenantScope = DI.resolve(PersonalDataScope);
    for (const [tenant, part] of Object.entries(tenants)) {
      parts.set(tenant, committed(part) ? await tenantScope.inTenant(tenant, () => this.replay(part)) : part);
    }
    return { ...(await this.replay(global)), tenants: Object.fromEntries(parts), ...(notVisited ? { notVisited } : {}) };
  }

  private replay(report: ErasureReport): Promise<ErasureReport> {
    refuseOtherScope(report);
    return tellErased({ subject: report.subject, log: this.log }, report);
  }
}

export function privacy(container: IContainer = DI.RootContainer): PrivacyService {
  return container.resolve(PrivacyService);
}
