import { DI, Injectable, Singleton } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import type { ScheduleDefinition } from '../interfaces.js';
import { ScheduleModel } from '../models/ScheduleModel.js';
import { definitionHash, serializeDefinition } from '../registry/definitions.js';
import { NoScheduleTenancy, ScheduleTenancy } from '../tenancy.js';
import { nextOccurrence } from '../time/spec.js';
import { GLOBAL_TENANT, scheduleRow } from './keys.js';

/** Writes of one pass; the first pass over many tenants continues on the following ticks. */
export const RECONCILE_WRITES_PER_PASS = 500;

/** The first fire time of a new or revived instance: the next occurrence after now; nothing before it is caught up. */
export function firstInstanceRun(def: ScheduleDefinition, now: number): number | null {
  if (!def.enabled) return null;
  if (def.spec.kind === 'at') return def.spec.at > now ? def.spec.at : null;
  return nextOccurrence(def.spec, now);
}

/**
 * The rows of `tenancy: 'each'` schedules follow the active tenants: a tenant that became active gets its row, the
 * row of a tenant that is no longer active is orphaned (the loop skips it, `scheduler:prune` deletes it), and a
 * tenant active again gets its row back with its pause state and failure count.
 */
@Singleton()
@Injectable()
export class ScheduleInstances {
  @Logger('SCHEDULER')
  protected Log: Log;

  /** One pass; false when it stopped at its write budget. */
  public async reconcile(defs: ScheduleDefinition[], now: number): Promise<boolean> {
    const each = defs.filter((d) => d.tenancy === 'each');
    if (each.length === 0) return true;
    const tenancy = await Promise.resolve(DI.resolve(ScheduleTenancy));
    // no tenant source is not "no active tenant": the instances other replicas created stay, and their runs are refused
    if (tenancy instanceof NoScheduleTenancy) return true;
    const active = new Set(await tenancy.activeTenants());
    const rows = await ScheduleModel.query()
      .whereIn(
        'Name',
        each.map((d) => d.name),
      )
      .where('Tenant', '<>', GLOBAL_TENANT);
    this.warnIfAllOrphaned(rows, active);

    let budget = RECONCILE_WRITES_PER_PASS;
    for (const def of each) {
      budget = await this.reconcileOne(
        def,
        active,
        rows.filter((r) => r.Name === def.name),
        now,
        budget,
      );
      if (budget <= 0) return false;
    }
    return true;
  }

  /** A source that answers an empty list by mistake looks like every tenant suspended; make the moment visible. */
  protected warnIfAllOrphaned(rows: ScheduleModel[], active: ReadonlySet<string>): void {
    const live = rows.filter((r) => !r.Orphaned);
    if (live.length === 0 || live.some((r) => active.has(r.Tenant))) return;
    this.Log.warn(
      `scheduler: this pass orphans every live instance of the per-tenant schedules (${live.length}): the tenant source lists none of their tenants as active; a prune across all tenants now deletes their pause state`,
    );
  }

  protected async reconcileOne(
    def: ScheduleDefinition,
    active: ReadonlySet<string>,
    rows: ScheduleModel[],
    now: number,
    budget: number,
  ): Promise<number> {
    let left = budget;
    const present = new Set(rows.map((r) => r.Tenant));
    for (const tenant of active) {
      if (left <= 0) return left;
      if (present.has(tenant)) continue;
      await this.insert(def, tenant, now);
      left -= 1;
    }
    for (const row of rows) {
      if (left <= 0) return left;
      const wanted = active.has(row.Tenant);
      if (wanted === !row.Orphaned) continue;
      await (wanted ? this.revive(def, row, now) : this.orphan(row, now));
      left -= 1;
    }
    return left;
  }

  protected async insert(def: ScheduleDefinition, tenant: string, now: number): Promise<void> {
    try {
      await ScheduleModel.create({
        Name: def.name,
        Tenant: tenant,
        Definition: serializeDefinition(def),
        DefinitionHash: definitionHash(def),
        NextRunAt: firstInstanceRun(def, now),
        Paused: false,
        HardPaused: false,
        PausedReason: null,
        ConsecutiveFailures: 0,
        Orphaned: false,
        UpdatedAt: now,
      });
    } catch (err) {
      if (!(await ScheduleModel.where(scheduleRow({ name: def.name, tenant })).first())) throw err;
      this.Log.trace(`instance ${tenant} of schedule ${def.name} already inserted by another replica: ${(err as Error).message}`);
    }
  }

  protected async orphan(row: ScheduleModel, now: number): Promise<void> {
    await ScheduleModel.update({ Orphaned: true, UpdatedAt: now })
      .where(scheduleRow({ name: row.Name, tenant: row.Tenant }))
      .where('Orphaned', false);
  }

  protected async revive(def: ScheduleDefinition, row: ScheduleModel, now: number): Promise<void> {
    await ScheduleModel.update({ Orphaned: false, NextRunAt: firstInstanceRun(def, now), UpdatedAt: now })
      .where(scheduleRow({ name: row.Name, tenant: row.Tenant }))
      .where('Orphaned', true);
  }
}
