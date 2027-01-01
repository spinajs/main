import { Injectable, Singleton } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { ScheduleModel } from '../models/ScheduleModel.js';
import { omitUndefined } from '@spinajs/util';
import { definitionHash, serializeDefinition, timingKey } from '../registry/definitions.js';
import { nextOccurrence } from '../time/spec.js';
import type { ScheduleDefinition } from '../interfaces.js';
import { GLOBAL_TENANT, scheduleRow } from './keys.js';
import { firstInstanceRun } from './ScheduleInstances.js';

export function initialNextRun(def: ScheduleDefinition, now: number): number | null {
  if (!def.enabled || def.runOn === 'all') return null;
  // Even when already past, so misfire handling sees it.
  if (def.spec.kind === 'at') return def.spec.at;
  return nextOccurrence(def.spec, now);
}

export interface DefinitionSyncOptions {
  /**
   * True (default) for the scheduler loop: it rewrites changed definitions and marks rows it does not
   * know orphaned (and un-orphans the ones it knows). False for a process that does not run schedules
   * (CLI, API-only replica): its definitions may be older or incomplete, so it only inserts missing rows.
   */
  owner?: boolean;
}

@Singleton()
@Injectable()
export class DefinitionSync {
  @Logger('SCHEDULER')
  protected Log: Log;

  public async sync(defs: ScheduleDefinition[], now: number, options: DefinitionSyncOptions = {}): Promise<void> {
    const owner = options.owner ?? true;
    const rows = await ScheduleModel.all();

    for (const def of defs) {
      if (def.tenancy === 'each') {
        // a tenant's row is the reconciler's to create; the loop keeps the definition of every row current
        if (owner) {
          await this.rewriteInstances(
            def,
            rows.filter((r) => r.Name === def.name && r.Tenant !== GLOBAL_TENANT),
            now,
          );
        }
        continue;
      }
      await this.syncGlobal(
        def,
        rows.find((r) => r.Name === def.name && r.Tenant === GLOBAL_TENANT),
        now,
        owner,
      );
    }

    if (owner) await this.orphanUnfit(defs, rows, now);
  }

  protected async syncGlobal(
    def: ScheduleDefinition,
    existing: ScheduleModel | undefined,
    now: number,
    owner: boolean,
  ): Promise<void> {
    const serialized = serializeDefinition(def);
    const hash = definitionHash(def);

    if (!existing) {
      await this.insert(def, serialized, hash, now);
      return;
    }

    if (existing.DefinitionHash === hash && !existing.Orphaned) return;

    // definition, NextRunAt and Orphaned stay as the loop wrote them
    if (!owner) return;

    // Conditional on the old hash, so of several replicas booting together only one rewrites the row.
    // NextRunAt is written only on a timing change: the value read above may have been claimed and advanced since.
    const timingChanged = timingKey(existing.Definition ?? {}) !== timingKey(serialized);
    await ScheduleModel.update(
      omitUndefined({
        Definition: serialized,
        DefinitionHash: hash,
        Orphaned: false,
        NextRunAt: timingChanged ? initialNextRun(def, now) : undefined,
        UpdatedAt: now,
      }),
    )
      .where(scheduleRow(def.name))
      .where('DefinitionHash', existing.DefinitionHash);
  }

  /** One statement per old definition rewrites every tenant's row of it; their orphan state is the reconciler's. */
  protected async rewriteInstances(def: ScheduleDefinition, rows: ScheduleModel[], now: number): Promise<void> {
    const serialized = serializeDefinition(def);
    const hash = definitionHash(def);
    const stale = new Map<string, ScheduleModel>();
    for (const row of rows) if (row.DefinitionHash !== hash && !stale.has(row.DefinitionHash)) stale.set(row.DefinitionHash, row);

    for (const [oldHash, sample] of stale) {
      const timingChanged = timingKey(sample.Definition ?? {}) !== timingKey(serialized);
      await ScheduleModel.update(
        omitUndefined({
          Definition: serialized,
          DefinitionHash: hash,
          NextRunAt: timingChanged ? firstInstanceRun(def, now) : undefined,
          UpdatedAt: now,
        }),
      )
        .where('Name', def.name)
        .where('Tenant', '<>', GLOBAL_TENANT)
        .where('DefinitionHash', oldHash);
    }
  }

  /** A row whose schedule has no definition any more, or a row of the other kind (a global row of a per-tenant schedule, or the reverse). */
  protected async orphanUnfit(defs: ScheduleDefinition[], rows: ScheduleModel[], now: number): Promise<void> {
    const modes = new Map(defs.map((d) => [d.name, d.tenancy]));
    for (const r of rows) {
      const mode = modes.get(r.Name);
      if (r.Orphaned || (mode !== undefined && (mode === 'each') === (r.Tenant !== GLOBAL_TENANT))) continue;
      await ScheduleModel.update({ Orphaned: true, UpdatedAt: now })
        .where(scheduleRow({ name: r.Name, tenant: r.Tenant }))
        .where('Orphaned', false);
      this.Log.warn(
        `schedule ${r.Name}${r.Tenant === GLOBAL_TENANT ? '' : ` (tenant ${r.Tenant})`} has no definition of its kind any more; marked orphaned (scheduler:prune removes it)`,
      );
    }
  }

  protected async insert(def: ScheduleDefinition, serialized: Record<string, unknown>, hash: string, now: number): Promise<void> {
    try {
      await ScheduleModel.create({
        Name: def.name,
        Tenant: GLOBAL_TENANT,
        Definition: serialized,
        DefinitionHash: hash,
        NextRunAt: initialNextRun(def, now),
        Paused: false,
        HardPaused: false,
        PausedReason: null,
        ConsecutiveFailures: 0,
        Orphaned: false,
        UpdatedAt: now,
      });
    } catch (err) {
      if (!(await ScheduleModel.where(scheduleRow(def.name)).first())) throw err;
      this.Log.trace(`schedule ${def.name} already inserted by another replica: ${(err as Error).message}`);
    }
  }
}
