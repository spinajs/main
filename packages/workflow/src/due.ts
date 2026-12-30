import { AsyncService, Autoinject, Injectable, LazyInject, NewInstance } from '@spinajs/di';
import type { RowLease } from '@spinajs/durable';
import { Log, Logger } from '@spinajs/log-common';
import { concat, outer, type ISelectQueryBuilder, type IWhereBuilder } from '@spinajs/orm';
import { WorkflowEventModel } from './models/WorkflowEventModel.js';
import { WorkflowInstanceModel } from './models/WorkflowInstanceModel.js';
import { WorkflowStepModel } from './models/WorkflowStepModel.js';
import { WorkflowRegistry, type RegisteredWorkflow } from './registry.js';
import { WorkflowTenancy } from './tenancy.js';

const DUE_STATUSES = ['running', 'sleeping', 'waiting', 'compensating'];

function registeredVersions(defs: RegisteredWorkflow[]) {
  return function (this: IWhereBuilder<unknown>) {
    defs.forEach((d, i) => {
      const pair = function (this: IWhereBuilder<unknown>) {
        this.where('Workflow', d.name).where('Version', d.version);
      };
      if (i === 0) this.where(pair);
      else this.orWhere(pair);
    });
  };
}

/** Semantic 1: running or compensating with no wake time, or any of the due statuses whose wake time has come. */
function dueNow(now: number) {
  return function (this: IWhereBuilder<unknown>) {
    this.where(function (this: IWhereBuilder<unknown>) {
      this.whereIn('Status', ['running', 'compensating']).whereNull('WakeAt');
    }).orWhere('WakeAt', '<=', now);
  };
}

/** The instances one replica may claim now. */
@NewInstance()
@Injectable()
export class DueInstances extends AsyncService {
  @Logger('WORKFLOW')
  protected Log: Log;

  @Autoinject(WorkflowRegistry)
  protected Registry: WorkflowRegistry;

  @LazyInject(WorkflowTenancy)
  protected Tenancy: WorkflowTenancy;

  /** When each missing `workflow#version` was last reported. */
  protected warnedAt = new Map<string, number>();

  constructor(
    protected readonly lease: RowLease,
    protected readonly leaseTtl: number,
  ) {
    super();
  }

  /** D5: an instance of an unregistered version stays untouched, so it is reported again once per `leaseTtl`. */
  public async warnMissingVersions(now: number): Promise<void> {
    for (const m of await this.Registry.missing()) {
      const key = `${m.workflow}#${m.version}`;
      const last = this.warnedAt.get(key);
      if (last !== undefined && now - last < this.leaseTtl) continue;
      this.warnedAt.set(key, now);
      this.Log.warn({ ...m }, "workflow '${workflow}' version ${version} is not registered; ${instances} unfinished instance(s) stay untouched");
    }
  }

  /**
   * The signalled-wait query gets a reserved share of the slots and goes first: a flood of due timers must not
   * starve an instance whose signal landed while it was being parked (D7). Both reads go to the primary.
   */
  public async find(now: number, limit: number): Promise<WorkflowInstanceModel[]> {
    const defs = this.Registry.all();
    if (defs.length === 0) return [];
    const signalled = await this.signalled(now, defs, Math.max(1, Math.floor(limit / 4)));
    const seen = new Set(signalled.map((r) => r.Id));
    const timed = WorkflowInstanceModel.query().onPrimary().whereIn('Status', DUE_STATUSES).where(this.lease.free(now)).where(registeredVersions(defs)).where(dueNow(now));
    // in SQL, not skipped after the read: due instances of a tenant would otherwise take every slot of the limit
    if (!this.entersTenants()) timed.whereNull('Tenant');
    const rows = await timed.orderBy('UpdatedAt').take(limit);
    return [...signalled, ...rows.filter((r) => !seen.has(r.Id))].slice(0, limit);
  }

  /** Waiting instances with a pending event of the name they wait for: the signal landed while they were being parked. */
  public signalled(now: number, defs: RegisteredWorkflow[], limit: number): ISelectQueryBuilder<WorkflowInstanceModel[]> {
    const named = WorkflowEventModel.query().where('State', 'pending').whereColumn('InstanceId', '=', outer('Id')).whereColumn('Name', '=', outer('WaitingFor'));
    // '*' waits for several names: an event counts only if a wait of its name is pending (the exact-collation key range)
    const anyName = WorkflowEventModel.query().where('State', 'pending').whereColumn('InstanceId', '=', outer('Id'));
    const pendingWait = WorkflowStepModel.query()
      .whereColumn('InstanceId', '=', outer('Id', 2))
      .where('Kind', 'wait')
      .where('Status', 'pending')
      .whereColumn('Key', '>=', concat('wait:', outer('Name'), '#'))
      .whereColumn('Key', '<', concat('wait:', outer('Name'), '$'));
    anyName.whereExist(pendingWait);
    // filtered before the LIMIT: unregistered versions must not take the reserved slots
    const query = WorkflowInstanceModel.query()
      .onPrimary()
      .where('Status', 'waiting')
      .where(this.lease.free(now))
      .where(registeredVersions(defs))
      .where(function () {
        this.whereExist(named).orWhere(function () {
          this.where('WaitingFor', '*').whereExist(anyName);
        });
      });
    if (!this.entersTenants()) query.whereNull('Tenant');
    return query.orderBy('UpdatedAt').take(limit);
  }

  /** False in a process without `@spinajs/tenancy/workflow`: an instance of a tenant waits for a replica that can enter it. */
  protected entersTenants(): boolean {
    return this.Tenancy.entersActivations();
  }
}
