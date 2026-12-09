import { v4 as uuidv4 } from 'uuid';
import { Autoinject, DI, Injectable, Singleton } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { Orm } from '@spinajs/orm';
import type { IWhereBuilder } from '@spinajs/orm';
import { DataValidator } from '@spinajs/validation';
import {
  ActionContext,
  ErrorFilter,
  ErrorGroupInfo,
  ErrorGroupNotFound,
  ErrorGroupStatus,
  InvalidRunParams,
  InvalidRunState,
  isTerminalStatus,
  Page,
  PauseOptions,
  PruneResult,
  RETRYABLE_RUN_STATUSES,
  RetryOptions,
  RunConflict,
  RunDetail,
  RunEventListener,
  RunFilter,
  RunInfo,
  RunNotFound,
  RunNowOptions,
  RunNowResult,
  RunTrigger,
  ScheduleDetail,
  ScheduleInfo,
  ScheduleNotFound,
  SchedulePaused,
  SchedulerNotRunning,
  SchedulerScopeRefused,
  SchedulerService,
  ScheduleTenantRequired,
  SubscribeOptions,
  SubscribeTarget,
  TriggeredBy,
  Unsubscribe,
} from '../contract.js';
import { runSchedulerActionHooks, type SchedulerAction } from '../actions.js';
import { defined, jsonColumn } from '../models/converters.js';
import { ErrorGroupModel } from '../models/ErrorGroupModel.js';
import { RunAttemptModel } from '../models/RunAttemptModel.js';
import { RunLogModel } from '../models/RunLogModel.js';
import { RunModel } from '../models/RunModel.js';
import { RunStepModel } from '../models/RunStepModel.js';
import { ScheduleModel } from '../models/ScheduleModel.js';
import {
  GLOBAL_TENANT,
  runScheduleKey,
  runsOf,
  runTenantOf,
  scheduleKey,
  scheduleRow,
  type ScheduleKey,
  type ScheduleRef,
} from '../store/keys.js';
import { ScheduleTenancy, type ScheduleVisibility } from '../tenancy.js';
import type { ScheduleDefinition } from '../interfaces.js';
import { automaticRetry } from '../policy/retry.js';
import { ScheduleRegistry } from '../registry/ScheduleRegistry.js';
import { RetentionService } from '../retention/RetentionService.js';
import { toRunEvent } from '../run/events.js';
import { RunEventHub } from '../run/RunEventHub.js';
import { RunEventWriter } from '../run/RunEventWriter.js';
import { abortWaitingRun, CancelDeps } from '../run/cancel.js';
import { journalAttemptEnd } from '../run/end.js';
import { RunFinalizer } from '../run/RunFinalizer.js';
import { InlineRunner, type InlineRunOptions } from '../run/inline.js';
import type { RunContext } from '../run/RunContext.js';
import { activeSchedulers } from '../Scheduler.js';
import { SchedulerSignals } from '../signals.js';
import { DefinitionSync } from '../store/DefinitionSync.js';
import { LeaseStore } from '../store/LeaseStore.js';
import { Clock, DbClock, TimerHandle } from '@spinajs/durable';
import { fireTime } from '../time/occurrences.js';
import { ERROR_GROUP_STATUSES } from './statuses.js';
import { nextOccurrence } from '../time/spec.js';
import {
  toArray,
  toAttemptInfo,
  toErrorGroupInfo,
  toMs,
  toParamErrors,
  toRunInfo,
  toScheduleInfo,
  toStepInfo,
} from './mappers.js';

const DEFAULT_PAGE = 50;
const MAX_PAGE = 500;
const RECENT_RUNS = 20;
const DETAIL_LOGS = 200;
const CANCEL_ROUNDS = 3;
/** Ids per `IN (...)` list. */
const ID_BATCH = 500;

export interface NewManualRun {
  trigger: RunTrigger;
  triggeredBy: TriggeredBy;
  params: Record<string, unknown> | null;
  now: number;
  forced: boolean;
  /** Claim order of queued runs; defaults to `now`. */
  createdAt?: number;
  parentRunId?: string;
  attempt?: number;
  resumeFrom?: { runId: string; fromStep?: string } | null;
  checkpoint?: unknown;
  /** The tenant of the instance the run belongs to; null (default) for the global instance. */
  tenant?: string | null;
}

const intOr = (v: number | undefined, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : fallback;

/** What an action hands back: its result for the caller and what it did for the hooks. */
interface Acted<T> {
  result: T;
  details?: Record<string, unknown>;
}

/**
 * The single façade over schedules and runs; the CLI and `@spinajs/scheduler-http` call only this.
 * Expected failures are thrown as the contract's error classes, which `httpStatusForError` /
 * `exitCodeForError` map; anything else is an internal error.
 */
@Singleton()
@Injectable(SchedulerService)
export class DefaultSchedulerService extends SchedulerService {
  @Logger('SCHEDULER')
  protected Log: Log;

  /** Never read: injecting it resolves the Orm, which binds the models, before `resolve()` syncs the definitions. */
  @Autoinject(Orm)
  protected Orm: Orm;

  @Autoinject(ScheduleRegistry)
  protected Registry: ScheduleRegistry;

  @Autoinject(DefinitionSync)
  protected Sync: DefinitionSync;

  @Autoinject(DbClock)
  protected Clock: DbClock;

  @Autoinject(Clock)
  protected Timers: Clock;

  @Autoinject(RunEventHub)
  protected Hub: RunEventHub;

  @Autoinject(RunEventWriter)
  protected Events: RunEventWriter;

  @Autoinject(RunFinalizer)
  protected Finalizer: RunFinalizer;

  @Autoinject(DataValidator)
  protected Validator: DataValidator;

  @Autoinject(SchedulerSignals)
  protected Signals: SchedulerSignals;

  @Autoinject(RetentionService)
  protected Retention: RetentionService;

  @Autoinject(InlineRunner)
  protected Inline: InlineRunner;

  /** A process that never starts the loop (CLI, API-only replica) still sees every schedule. */
  public async resolve(): Promise<void> {
    await this.Sync.sync(this.Registry.all(), await this.Clock.sync(), { owner: false });
    await super.resolve();
  }

  protected visibility(): ScheduleVisibility {
    return DI.resolve(ScheduleTenancy).visibility();
  }

  /**
   * The instance a call by name addresses. Inside a tenant: that tenant's instance of a per-tenant schedule; a global
   * schedule is not visible there. Otherwise the global instance; a per-tenant schedule needs a tenant.
   */
  protected instanceOf(name: string): ScheduleKey {
    const seen = this.visibility();
    const each = this.Registry.find(name)?.tenancy === 'each';
    if (seen.kind === 'tenant') {
      if (!each) throw new ScheduleNotFound(name);
      return { name, tenant: seen.id };
    }
    if (each) throw new ScheduleTenantRequired(name);
    return scheduleKey(name);
  }

  protected visibleRun(run: RunModel): boolean {
    const seen = this.visibility();
    if (seen.kind === 'all') return true;
    return runTenantOf(runScheduleKey(run)) === (seen.kind === 'tenant' ? seen.id : null);
  }

  /**
   * Error groups and schedule streams are kept per schedule name, so those of a schedule that runs per tenant mix
   * its tenants' runs. The registry may no longer define it; a tenant's instance row still tells.
   */
  protected async holdsTenants(schedule: string): Promise<boolean> {
    if (this.Registry.find(schedule)?.tenancy === 'each') return true;
    return !!(await ScheduleModel.where('Name', schedule).where('Tenant', '!=', GLOBAL_TENANT).first());
  }

  public async listSchedules(): Promise<ScheduleInfo[]> {
    const now = await this.now();
    const seen = this.visibility();
    const query = ScheduleModel.query();
    if (seen.kind !== 'all') query.where('Tenant', seen.kind === 'tenant' ? seen.id : GLOBAL_TENANT);
    const rows = await query.orderBy('Name');
    const lastIds = rows.map((r) => r.LastRunId).filter((id): id is string => !!id);
    const last = lastIds.length ? await RunModel.query().whereIn('Id', lastIds) : [];
    const running = await RunModel.where('Status', 'running');
    return rows.map((row) =>
      toScheduleInfo(
        row,
        this.Registry.find(row.Name),
        running.find((r) => r.Schedule === row.Name && (r.Tenant ?? GLOBAL_TENANT) === row.Tenant) ?? last.find((r) => r.Id === row.LastRunId) ?? null,
        now,
      ),
    );
  }

  public async getSchedule(name: string): Promise<ScheduleDetail> {
    const now = await this.now();
    const row = await this.loadScheduleRow(this.instanceOf(name));
    const recent = await this.listRuns({ schedule: name, limit: RECENT_RUNS });
    const openErrors = await this.listErrors({ schedule: name, status: 'open' });
    return {
      ...toScheduleInfo(row, this.Registry.find(name), await this.lastRunOf(row), now),
      definition: row.Definition ?? {},
      recentRuns: recent.items,
      openErrors,
    };
  }

  public async listRuns(filter: RunFilter = {}): Promise<Page<RunInfo>> {
    const now = await this.now();
    const limit = Math.min(Math.max(intOr(filter.limit, DEFAULT_PAGE), 1), MAX_PAGE);
    const offset = Math.max(intOr(filter.offset, 0), 0);
    const from = filter.from !== undefined ? toMs(filter.from, 'from') : undefined;
    const to = filter.to !== undefined ? toMs(filter.to, 'to') : undefined;
    const seen = this.visibility();
    const apply = <B extends IWhereBuilder<unknown>>(q: B): B => {
      if (filter.schedule) q.where('Schedule', filter.schedule);
      if (seen.kind === 'tenant') q.where('Tenant', seen.id);
      else if (seen.kind === 'none') q.whereNull('Tenant');
      if (filter.status) q.whereIn('Status', toArray(filter.status));
      if (filter.trigger) q.whereIn('Trigger', toArray(filter.trigger));
      if (from !== undefined) q.where('CreatedAt', '>=', from);
      if (to !== undefined) q.where('CreatedAt', '<=', to);
      return q;
    };
    // Postgres returns COUNT(*) as an int8 string
    const total = Number(await RunModel.count((b) => void apply(b as IWhereBuilder<unknown>)));
    const rows = await apply(RunModel.query()).orderByDescending('CreatedAt').skip(offset).take(limit);
    return { items: rows.map((r) => this.info(r, now)), total, limit, offset };
  }

  public async getRun(id: string): Promise<RunDetail> {
    const now = await this.now();
    const run = await this.loadRun(id);
    const attempts = await RunAttemptModel.where('RunId', id).orderBy('Attempt');
    const steps = await RunStepModel.where('RunId', id).orderBy('Id');
    const logs = await RunLogModel.where('RunId', id)
      .whereIn('Kind', ['log', 'message', 'error'])
      .orderByDescending('Seq')
      .take(DETAIL_LOGS);
    return {
      ...this.info(run, now),
      attempts: attempts.map(toAttemptInfo),
      steps: steps.map(toStepInfo),
      logs: logs.reverse().map(toRunEvent),
      checkpoint: run.Checkpoint ?? null,
    };
  }

  /** Synthetic `progress` events are passed through as the hub delivers them. */
  public async subscribe(
    target: SubscribeTarget,
    listener: RunEventListener,
    options?: SubscribeOptions,
  ): Promise<Unsubscribe> {
    if ('runId' in target) await this.loadRun(target.runId);
    else if (this.visibility().kind === 'tenant') {
      throw new SchedulerScopeRefused(
        'scheduler: a schedule stream carries the runs of every tenant; inside a tenant scope subscribe to one run',
      );
    } else if (this.visibility().kind === 'none' && (await this.holdsTenants(target.schedule))) {
      throw new SchedulerScopeRefused(
        `scheduler: the stream of schedule '${target.schedule}' carries the runs of its tenants; subscribe across all tenants or to one run`,
      );
    } else if (!this.Registry.find(target.schedule)) await this.loadScheduleRow(target.schedule);
    return this.Hub.subscribe(target, listener, options);
  }

  public async listErrors(filter: ErrorFilter = {}): Promise<ErrorGroupInfo[]> {
    const seen = this.visibility();
    // a group's samples may hold the data of any tenant that ran its schedule
    if (seen.kind === 'tenant') return [];
    let q = ErrorGroupModel.query();
    if (filter.schedule) q = q.where('Schedule', filter.schedule);
    if (filter.status) q = q.whereIn('Status', toArray(filter.status));
    const groups = await q.orderByDescending('LastSeen');
    if (seen.kind === 'all') return groups.map(toErrorGroupInfo);

    const hidden = new Set<string>();
    // spinajs-orm-ignore ORM102: one look-up per distinct schedule name of the groups read, by the key's leading column
    for (const schedule of new Set(groups.map((g) => g.Schedule))) {
      if (await this.holdsTenants(schedule)) hidden.add(schedule);
    }
    return groups.filter((g) => !hidden.has(g.Schedule)).map(toErrorGroupInfo);
  }

  /**
   * A `runOn: 'all'` schedule may be run manually too: the run is `Forced` (no schedule lease) and
   * executes once, on the first replica that claims it while not running that schedule itself. Local
   * occurrences on replicas are per-replica work, so there only a queued manual run is a conflict.
   */
  public async runNow(name: string, o: RunNowOptions): Promise<RunNowResult> {
    const request = { schedule: name, force: !!o.force, params: o.params ?? null };
    const runId = await this.acted('run', o.triggeredBy, request, async () => {
      const def = this.Registry.get(name);
      const key = this.instanceOf(name);
      const params = this.validateParams(def, o.params);
      const now = await this.now();
      await this.assertManualRunsAllowed(key);

      const busy = await this.busyRunId(def, key, now);
      if (busy && !o.force) throw new RunConflict(`schedule '${name}' already has run ${busy} in progress`, busy);

      // loops of other replicas are invisible from here, so without a local one only a bounded wait can end
      if (o.wait === true && !activeSchedulers().some((s) => s.isStarted())) throw new SchedulerNotRunning(name);

      const forced = def.runOn === 'all' || (!!busy && def.overlap === 'skip');
      const run = await this.createQueuedRun(def, {
        trigger: 'manual',
        triggeredBy: o.triggeredBy,
        params,
        now,
        forced,
        tenant: runTenantOf(key),
      });
      this.audit('run', o.triggeredBy, {
        schedule: name,
        tenant: runTenantOf(key),
        runId: run.Id,
        force: !!o.force,
        params,
      });
      this.wakeLocal();
      return { result: run.Id, details: { runId: run.Id, forced, tenant: runTenantOf(key) } };
    });

    // Outside the hooks: a hook's record of the action must not wait for the run to end.
    if (!o.wait) return { runId };
    const timeoutMs = typeof o.wait === 'object' ? o.wait.timeoutMs : undefined;
    return { runId, run: await this.waitForEnd(runId, timeoutMs) };
  }

  public override async runInline<T>(
    schedule: string,
    fn: (ctx: RunContext) => Promise<T>,
    opts?: InlineRunOptions,
  ): Promise<T> {
    // adopt: a schedule declared after boot (its class was imported lazily)
    const def = this.Registry.find(schedule) ?? this.Registry.adopt(schedule);
    const key = this.instanceOf(def.name);
    if (!(await ScheduleModel.where(scheduleRow(key)).first())) {
      // a tenant's instance is the reconciler's to create
      if (key.tenant !== GLOBAL_TENANT) throw new ScheduleNotFound(schedule);
      // its row is inserted on first use, and again when pruned while the definition lives on
      await this.Sync.sync([def], await this.now(), { owner: false });
    }
    await this.assertManualRunsAllowed(key);
    return this.Inline.run(def, fn, opts, key.tenant);
  }

  /** A running run is only flagged: its holder, the reaper and the claim of a retry all end a flagged run. */
  public async cancel(runId: string, ctx: ActionContext): Promise<RunInfo> {
    return this.acted('cancel', ctx.triggeredBy, { runId }, async () => {
      // every write is conditional on the state just read; a run that moved on meanwhile is looked at again
      for (let round = 0; round < CANCEL_ROUNDS; round++) {
        const run = await this.loadRun(runId);
        // abortWaitingRun updates the row object in place
        const status = run.Status;
        const now = await this.now();
        if (run.Status === 'queued' || run.Status === 'retrying' || run.Status === 'emitted') {
          if (!(await abortWaitingRun(run, now, this.cancelDeps(run)))) continue;
        } else if (run.Status === 'running') {
          const r = await RunModel.update({ CancelRequested: true }).where('Id', runId).where('Status', 'running');
          if (r.RowsAffected !== 1) continue;
          const local = activeSchedulers().filter((s) => s.abortLocal(runId, 'cancelled'));
          if (!local.length && run.LeaseUntil !== null && run.LeaseUntil < now) await this.endAbandonedRun(run, now);
        } else {
          throw new InvalidRunState(
            `run ${runId} is ${run.Status}; only queued, retrying, running or emitted runs can be cancelled`,
            run.Status,
          );
        }
        this.audit('cancel', ctx.triggeredBy, { runId, schedule: run.Schedule, status: run.Status });
        return {
          result: this.info(await this.loadRun(runId), now),
          details: { schedule: run.Schedule, tenant: run.Tenant ?? null, status },
        };
      }
      const current = await this.loadRun(runId);
      throw new InvalidRunState(`run ${runId} kept changing state (now ${current.Status}); try again`, current.Status);
    });
  }

  /**
   * A new linked run (`trigger: retry`, attempt `parent + 1`). `fromStep` implies resume; `resume`
   * defaults to the schedule's `resumable`. A resumed retry skips the parent's completed steps and
   * starts from its last checkpoint.
   */
  public async retry(runId: string, o: RetryOptions): Promise<RunNowResult> {
    const request = { runId, fromStep: o.fromStep ?? null, resume: o.resume ?? null, params: o.params ?? null };
    return this.acted('retry', o.triggeredBy, request, async () => {
      const plan = await this.planRetry(await this.loadRun(runId), o);
      const run = await this.createQueuedRun(plan.def, { ...plan.run, now: await this.now() });
      this.auditRetry(run, o);
      this.wakeLocal();
      return {
        result: { runId: run.Id },
        details: { schedule: run.Schedule, tenant: run.Tenant ?? null, retryRunId: run.Id, resumed: !!run.ResumeFrom },
      };
    });
  }

  /**
   * All retries are validated before the first is created, so a batch is never half done. They are never
   * `Forced` (also on `runOn: 'all'`), so they serialize on the schedule lease.
   */
  public async retryFailed(name: string, since: Date | string, ctx: ActionContext): Promise<{ runIds: string[] }> {
    // an invalid Date must reach toMs() inside the hooks, which rejects it with InvalidRunParams
    const sinceText = since instanceof Date && !Number.isNaN(since.getTime()) ? since.toISOString() : String(since);
    return this.acted('retry-failed', ctx.triggeredBy, { schedule: name, since: sinceText }, async () => {
      this.Registry.get(name);
      const key = this.instanceOf(name);
      const sinceMs = toMs(since, 'since');
      await this.assertManualRunsAllowed(key);
      const failed = await RunModel.query()
        .where(runsOf(key))
        .whereIn('Status', ['failed', 'dead'])
        .where('FinishedAt', '>=', sinceMs)
        .orderBy('FinishedAt');
      if (!failed.length) return { result: { runIds: [] }, details: { count: 0, runIds: [], tenant: runTenantOf(key) } };

      const retried = new Set<string>();
      // spinajs-orm-ignore ORM102: deliberate batching, one query per ID_BATCH failed run ids
      for (let i = 0; i < failed.length; i += ID_BATCH) {
        const ids = failed.slice(i, i + ID_BATCH).map((f) => f.Id);
        for (const child of await RunModel.query().whereIn('ParentRunId', ids)) {
          if (child.ParentRunId !== null) retried.add(child.ParentRunId);
        }
      }

      const o: RetryOptions = { triggeredBy: ctx.triggeredBy };
      const plans = [];
      for (const f of failed) {
        if (retried.has(f.Id)) continue;
        try {
          plans.push(await this.planRetry(f, o));
        } catch (err) {
          if (!(err instanceof InvalidRunParams)) throw err;
          throw new InvalidRunParams(
            `cannot retry run ${f.Id}: ${err.message}; retry it on its own with params, or narrow 'since'`,
            err.errors,
          );
        }
      }

      const now = await this.now();
      const runIds: string[] = [];
      for (const [i, plan] of plans.entries()) {
        // queued runs are claimed by CreatedAt; equal values would leave the order to the database
        const run = await this.createQueuedRun(plan.def, { ...plan.run, forced: false, now, createdAt: now + i });
        this.auditRetry(run, o);
        runIds.push(run.Id);
      }
      if (runIds.length) this.wakeLocal();
      return {
        result: { runIds },
        details: { count: runIds.length, runIds: runIds.slice(0, 100), tenant: runTenantOf(key) },
      };
    });
  }

  /** Stops scheduled runs; manual runs and retries go on unless `hard`. Replaces a pause by failures. */
  public async pause(name: string, o: PauseOptions): Promise<ScheduleInfo> {
    return this.acted('pause', o.triggeredBy, { schedule: name, hard: !!o.hard }, async () => {
      const key = this.instanceOf(name);
      await this.loadScheduleRow(key);
      const now = await this.now();
      await ScheduleModel.update({ Paused: true, PausedReason: 'manual', HardPaused: !!o.hard, UpdatedAt: now }).where(
        scheduleRow(key),
      );
      this.audit('pause', o.triggeredBy, { schedule: name, tenant: runTenantOf(key), hard: !!o.hard });
      return { result: await this.scheduleInfo(key, now), details: { tenant: runTenantOf(key) } };
    });
  }

  /**
   * Clears a manual pause or a pause by failures and resets the failure count. A `NextRunAt` whose fire
   * time passed during the pause moves to the first occurrence after now, so a long pause fires
   * nothing late; one still ahead is kept.
   */
  public async resume(name: string, ctx: ActionContext): Promise<ScheduleInfo> {
    return this.acted('resume', ctx.triggeredBy, { schedule: name }, async () => {
      const key = this.instanceOf(name);
      const row = await this.loadScheduleRow(key);
      const now = await this.now();
      const def = this.Registry.find(name);
      const missed =
        !!def && def.enabled && def.runOn === 'leader' && row.NextRunAt !== null && fireTime(def, row.NextRunAt) <= now;

      // nothing claims or advances a paused schedule's occurrence, so NextRunAt read above is current
      const resumed =
        row.Paused &&
        (
          await ScheduleModel.update(
            defined({
              Paused: false,
              PausedReason: null,
              HardPaused: false,
              ConsecutiveFailures: 0,
              NextRunAt: missed ? nextOccurrence(def.spec, now) : undefined,
              UpdatedAt: now,
            }),
          )
            .where(scheduleRow(key))
            .where('Paused', true)
        ).RowsAffected === 1;
      if (!resumed) {
        await ScheduleModel.update({ HardPaused: false, ConsecutiveFailures: 0, UpdatedAt: now }).where(
          scheduleRow(key),
        );
      }

      try {
        await this.Signals.healthChanged(name, 0);
      } catch (err) {
        this.Log.warn(err as Error, `could not signal the health of ${name}`);
      }
      this.audit('resume', ctx.triggeredBy, { schedule: name, tenant: runTenantOf(key) });
      return { result: await this.scheduleInfo(key, now), details: { resumed, tenant: runTenantOf(key) } };
    });
  }

  public async setErrorStatus(
    fingerprint: string,
    status: ErrorGroupStatus,
    ctx: ActionContext,
  ): Promise<ErrorGroupInfo> {
    return this.acted('error-status', ctx.triggeredBy, { fingerprint, status }, async () => {
      if (!ERROR_GROUP_STATUSES.includes(status)) {
        throw new InvalidRunParams(`unknown error status '${String(status)}'`, [
          { path: '/status', message: `must be one of ${ERROR_GROUP_STATUSES.join(', ')}` },
        ]);
      }
      const group = await ErrorGroupModel.where('Fingerprint', fingerprint).first();
      const seen = this.visibility();
      const hidden = seen.kind === 'tenant' || (seen.kind === 'none' && !!group && (await this.holdsTenants(group.Schedule)));
      if (!group || hidden) throw new ErrorGroupNotFound(fingerprint);
      await ErrorGroupModel.update({ Status: status }).where('Id', group.Id);
      this.audit('error-status', ctx.triggeredBy, { fingerprint, status, schedule: group.Schedule });
      return {
        result: toErrorGroupInfo(await ErrorGroupModel.where('Id', group.Id).first()),
        details: { schedule: group.Schedule },
      };
    });
  }

  /**
   * Deletes orphaned schedule rows, then everything past retention (`RetentionService.purge`). With no tenant scope
   * only the orphaned rows of no tenant: a deleted tenant's instances go across all tenants.
   */
  public async prune(ctx: ActionContext): Promise<PruneResult> {
    return this.acted('prune', ctx.triggeredBy, {}, async () => {
      const seen = this.visibility();
      if (seen.kind === 'tenant') {
        throw new SchedulerScopeRefused(
          'scheduler: prune deletes rows of every tenant; run it with no tenant scope or across all tenants',
        );
      }
      const now = await this.now();
      let orphanedSchedules = 0;
      const orphaned = ScheduleModel.where('Orphaned', true);
      if (seen.kind === 'none') orphaned.where('Tenant', GLOBAL_TENANT);
      for (const o of await orphaned) {
        // conditional: a replica that defines it again may have revived it meanwhile
        const r = await ScheduleModel.destroy()
          .where(scheduleRow({ name: o.Name, tenant: o.Tenant }))
          .where('Orphaned', true);
        orphanedSchedules += Number(r.RowsAffected);
      }
      const result = { orphanedSchedules, ...(await this.Retention.purge(now)) };
      this.audit('prune', ctx.triggeredBy, { ...result, allTenants: seen.kind === 'all' });
      return { result, details: { ...result } };
    });
  }

  protected cancelDeps(run: RunModel): CancelDeps {
    return { events: this.Events, finalizer: this.Finalizer, log: this.Log, def: this.Registry.find(run.Schedule) };
  }

  /**
   * Ends a flagged `running` run whose holder stopped renewing (e.g. a crashed `--local` CLI), so it
   * does not depend on a loop's reaper. Conditional on the observed lease, like the reaper.
   */
  protected async endAbandonedRun(run: RunModel, now: number): Promise<void> {
    const ended = await DI.resolve(LeaseStore).expireRun(run, now, {
      status: 'aborted',
      reason: 'cancelled',
      nextAttemptAt: null,
    });
    if (!ended) return;
    Object.assign(run, { Status: 'aborted', Reason: 'cancelled', CancelRequested: true, FinishedAt: now });
    await journalAttemptEnd(
      run,
      { now, status: 'aborted', reason: 'cancelled', error: null, attemptStatus: 'aborted' },
      this.Events,
      this.Log,
    );
    await this.Finalizer.finalized({
      run,
      def: this.Registry.find(run.Schedule),
      status: 'aborted',
      error: null,
      now,
      countsAsFailure: false,
    });
  }

  protected async planRetry(
    parent: RunModel,
    o: RetryOptions,
  ): Promise<{ def: ScheduleDefinition; run: Omit<NewManualRun, 'now'> }> {
    if (!RETRYABLE_RUN_STATUSES.includes(parent.Status)) {
      throw new InvalidRunState(
        `run ${parent.Id} is ${parent.Status}; only failed, dead or aborted runs can be retried`,
        parent.Status,
      );
    }
    const def = this.Registry.get(parent.Schedule);
    const params = this.validateParams(def, o.params ?? parent.Params);
    if (o.fromStep !== undefined && !(await RunStepModel.where('RunId', parent.Id).where('Name', o.fromStep).first())) {
      throw new InvalidRunParams(`run ${parent.Id} has no step '${o.fromStep}'`, [
        { path: '/fromStep', message: 'unknown step' },
      ]);
    }
    await this.assertManualRunsAllowed(runScheduleKey(parent));

    const resume = o.fromStep !== undefined || (o.resume ?? def.resumable);
    return {
      def,
      run: {
        trigger: 'retry',
        triggeredBy: o.triggeredBy,
        params,
        forced: def.runOn === 'all',
        parentRunId: parent.Id,
        tenant: parent.Tenant,
        attempt: parent.Attempt + 1,
        resumeFrom: resume ? { runId: parent.Id, ...(o.fromStep !== undefined ? { fromStep: o.fromStep } : {}) } : null,
        checkpoint: resume ? parent.Checkpoint ?? null : null,
      },
    };
  }

  protected auditRetry(run: RunModel, o: RetryOptions): void {
    this.audit('retry', o.triggeredBy, {
      schedule: run.Schedule,
      runId: run.Id,
      parentRunId: run.ParentRunId,
      fromStep: o.fromStep ?? null,
      resume: !!run.ResumeFrom,
    });
  }

  protected async assertManualRunsAllowed(ref: ScheduleRef): Promise<void> {
    if ((await this.loadScheduleRow(ref)).HardPaused) throw new SchedulePaused(scheduleKey(ref).name);
  }

  /**
   * The run a manual run would overlap: a queued run, else one waiting for its automatic retry (it is
   * still in progress), else a running one whose lease is live.
   */
  protected async busyRunId(def: ScheduleDefinition, key: ScheduleKey, now: number): Promise<string | null> {
    const queued = await RunModel.query().where(runsOf(key)).where('Status', 'queued').orderBy('CreatedAt').first();
    if (queued) return queued.Id;
    if (def.runOn === 'all') return null;
    const retrying = await RunModel.query()
      .where(runsOf(key))
      .where('Status', 'retrying')
      .orderBy('CreatedAt')
      .first();
    if (retrying) return retrying.Id;
    const running = await RunModel.query()
      .where(runsOf(key))
      .where('Status', 'running')
      .where('LeaseUntil', '>', now)
      .orderByDescending('StartedAt')
      .first();
    return running?.Id ?? null;
  }

  /** Returns what to store: a validated copy with ajv's coercion and defaults applied. */
  protected validateParams(
    def: ScheduleDefinition,
    params?: Record<string, unknown> | null,
  ): Record<string, unknown> | null {
    if (!def.paramsSchema) {
      if (params && Object.keys(params).length) {
        throw new InvalidRunParams(`schedule '${def.name}' takes no parameters`, [
          { path: '', message: 'no parameters are allowed' },
        ]);
      }
      return null;
    }
    // ajv coerces and fills defaults in place; never touch the caller's object
    const data = structuredClone(params ?? {});
    const [ok, errors] = this.Validator.tryValidate(def.paramsSchema, data);
    if (!ok) throw new InvalidRunParams(`invalid parameters for schedule '${def.name}'`, toParamErrors(errors ?? []));
    return data;
  }

  /**
   * `MaxAttempts` is the run's total attempt budget, the first attempt included. A manual retry starts at `parent + 1` and
   * still gets the schedule's whole automatic budget on top, also when the parent ran out of it (`dead`).
   */
  protected async createQueuedRun(def: ScheduleDefinition, o: NewManualRun): Promise<RunModel> {
    const attempt = o.attempt ?? 1;
    const run = await RunModel.create({
      Id: uuidv4(),
      Schedule: def.name,
      Tenant: o.tenant || null,
      Trigger: o.trigger,
      TriggeredBy: o.triggeredBy,
      ParentRunId: o.parentRunId ?? null,
      Params: o.params,
      Status: 'queued',
      Reason: null,
      Attempt: attempt,
      MaxAttempts: attempt + (automaticRetry(def)?.attempts ?? 1) - 1,
      NextAttemptAt: null,
      ScheduledAt: o.now,
      CreatedAt: o.createdAt ?? o.now,
      UpdatedAt: o.now,
      Progress: 0,
      CancelRequested: false,
      Forced: o.forced,
      ResumeFrom: o.resumeFrom ?? null,
      Checkpoint: jsonColumn(o.checkpoint),
    });
    await this.Events.write(run, attempt, { type: 'status', status: 'queued', reason: o.trigger });
    return run;
  }

  protected wakeLocal(): void {
    for (const s of activeSchedulers()) s.wake();
  }

  /** The run once it reached a terminal status, or as it is when `timeoutMs` passed (the run goes on). */
  protected async waitForEnd(runId: string, timeoutMs?: number): Promise<RunInfo> {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    let timer: TimerHandle = undefined;
    const off = await this.Hub.subscribe({ runId }, (e) => {
      if (e.type === 'status' && isTerminalStatus(e.status)) finish();
    });
    try {
      if (timeoutMs !== undefined) timer = this.Timers.setTimeout(finish, timeoutMs);
      await finished;
    } finally {
      off();
      if (timer !== undefined) this.Timers.clearTimeout(timer);
    }
    return this.info(await this.loadRun(runId), await this.now());
  }

  protected now(): Promise<number> {
    return this.Clock.sync();
  }

  protected async loadRun(id: string): Promise<RunModel> {
    const run = await RunModel.where('Id', id).first();
    if (!run || !this.visibleRun(run)) throw new RunNotFound(id);
    return run;
  }

  protected async loadScheduleRow(ref: ScheduleRef): Promise<ScheduleModel> {
    const row = await ScheduleModel.where(scheduleRow(ref)).first();
    if (!row) throw new ScheduleNotFound(scheduleKey(ref).name);
    return row;
  }

  /** A run in progress wins over the last finished one. */
  protected async lastRunOf(row: ScheduleModel): Promise<RunModel | null> {
    const running = await RunModel.query()
      .where(runsOf({ name: row.Name, tenant: row.Tenant }))
      .where('Status', 'running')
      .orderByDescending('StartedAt')
      .first();
    if (running) return running;
    return row.LastRunId ? (await RunModel.where('Id', row.LastRunId).first()) ?? null : null;
  }

  protected async scheduleInfo(key: ScheduleKey, now: number): Promise<ScheduleInfo> {
    const row = await this.loadScheduleRow(key);
    return toScheduleInfo(row, this.Registry.find(key.name), await this.lastRunOf(row), now);
  }

  protected info(run: RunModel, now: number): RunInfo {
    return toRunInfo(run, now, this.Registry.config.leaseTtl);
  }

  /** Runs an action inside every `SchedulerActionHook`. */
  protected async acted<T>(
    action: SchedulerAction,
    by: TriggeredBy,
    request: Record<string, unknown>,
    work: () => Promise<Acted<T>>,
  ): Promise<T> {
    // An object, not a `let`: TypeScript would keep it narrowed to undefined after the hooks ran.
    const ran: { done?: Acted<T> } = {};
    const info = Object.freeze({ action, triggeredBy: Object.freeze({ ...by }), request: Object.freeze({ ...request }) });

    await runSchedulerActionHooks(info, async () => {
      ran.done = await work();
      return Object.freeze({ ...ran.done.details });
    });

    // unreachable: runSchedulerActionHooks resolves only after work succeeded
    if (ran.done === undefined) throw new InvalidOperation(`the '${action}' action ended without a result`);
    return ran.done.result;
  }

  protected audit(action: string, by: TriggeredBy, details: Record<string, unknown>): void {
    this.Log.info(
      { audit: true, action, triggeredBy: by, ...details },
      `scheduler audit: ${action} by ${by.kind}:${by.id}`,
    );
  }
}
