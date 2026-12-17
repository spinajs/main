import { AsyncLocalStorage } from 'node:async_hooks';
import { ROOT_CONTEXT, context } from '@opentelemetry/api';
import { v4 as uuidv4 } from 'uuid';
import { AsyncService, Autoinject, DI, IInstanceCheck, Injectable, PerInstanceCheck } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import type { IWhereBuilder } from '@spinajs/orm';
import { QueueService } from '@spinajs/queue';
import type { AbortReason, RunStatus, RunTrigger } from './contract.js';
import { EmitMirror } from './emit/emit.js';
import { RunAbortedError } from './errors.js';
import type { ScheduleDefinition, SchedulerConfig } from './interfaces.js';
import { RunModel } from './models/RunModel.js';
import { ScheduleModel } from './models/ScheduleModel.js';
import { OccurrencePlan, planOccurrence } from './policy/misfire.js';
import { automaticRetry, decideAfterFailure } from './policy/retry.js';
import { ScheduleRegistry } from './registry/ScheduleRegistry.js';
import { abortWaitingRun } from './run/cancel.js';
import { journalAttemptEnd } from './run/end.js';
import { ExecutionHandle, RunExecutor } from './run/RunExecutor.js';
import { InlineRunner } from './run/inline.js';
import { RunEventWriter } from './run/RunEventWriter.js';
import { RunFinalizer } from './run/RunFinalizer.js';
import { SchedulerSignals } from './signals.js';
import { DefinitionSync } from './store/DefinitionSync.js';
import { ScheduleInstances } from './store/ScheduleInstances.js';
import { ScheduleTenancy } from './tenancy.js';
import { LeaseStore, OccurrenceInput, RunExpiry } from './store/LeaseStore.js';
import {
  GLOBAL_TENANT,
  instanceId,
  runScheduleKey,
  runsOf,
  runTenantOf,
  scheduleKey,
  scheduleRow,
  type ScheduleKey,
} from './store/keys.js';
import { defaultReplicaId } from './store/replica.js';
import { Clock, DbClock, TimerHandle } from '@spinajs/durable';
import { fireTime } from './time/occurrences.js';
import { nextOccurrence } from './time/spec.js';
import { toStructuredError } from './tracking/structured.js';

export interface SchedulerInstanceOptions {
  replicaId?: string;
  autoStart?: boolean;
  /**
   * False when this instance only executes runs it is handed (`scheduler:run --local`): its definition
   * sync then never orphans or rewrites schedule rows (see `DefinitionSyncOptions.owner`). Default true.
   */
  syncOwner?: boolean;
}

// A tick owes nothing to the request or command that woke it: no request store (tenant, principal, authz answers), no trace parent.
// T comes from `fn` alone: @types/node 18 declares the snapshot as an intersection, from which T infers as unknown.
function detached<T>(loop: ReturnType<typeof AsyncLocalStorage.snapshot>, fn: () => T): T {
  return loop(() => DI.resolve(AsyncLocalStorage).exit(() => context.with(ROOT_CONTEXT, fn)));
}

interface NewRun {
  status: RunStatus;
  trigger: RunTrigger;
  scheduledAt: number | null;
  now: number;
  owned: boolean;
  forced?: boolean;
  reason?: string | null;
  message?: string | null;
  finished?: boolean;
}

const INSTANCES = new Set<Scheduler>();
const SIGNAL_DRAIN_MAX_MS = 5000;
const CLAIM_PAGE_SIZE = 50;

const missedCount = (plan: OccurrencePlan) => (plan.skippedCapped ? `more than ${plan.skipped}` : String(plan.skipped));

/** Schedulers resolved in this process and not stopped; the service wakes them and aborts local runs through them. */
export function activeSchedulers(): Scheduler[] {
  return [...INSTANCES];
}

/**
 * The loop of one replica. Every tick reads database time once and uses it for every ownership
 * decision of that tick. One instance per replica id (several in one process in tests).
 */
@PerInstanceCheck()
@Injectable()
export class Scheduler extends AsyncService implements IInstanceCheck {
  @Logger('SCHEDULER')
  protected Log: Log;

  @Autoinject(ScheduleRegistry)
  protected Registry: ScheduleRegistry;

  @Autoinject(DefinitionSync)
  protected Sync: DefinitionSync;

  @Autoinject(DbClock)
  protected Clock: DbClock;

  @Autoinject(Clock)
  protected Timers: Clock;

  @Autoinject(RunEventWriter)
  protected Events: RunEventWriter;

  @Autoinject(RunFinalizer)
  protected Finalizer: RunFinalizer;

  @Autoinject(EmitMirror)
  protected Mirror: EmitMirror;

  @Autoinject(SchedulerSignals)
  protected Signals: SchedulerSignals;

  @Autoinject(InlineRunner)
  protected Inline: InlineRunner;

  @Autoinject(ScheduleInstances)
  protected Instances: ScheduleInstances;

  public readonly ReplicaId: string;
  public Leases: LeaseStore;
  protected Executor: RunExecutor;
  protected config: SchedulerConfig;
  protected active = new Map<string, ExecutionHandle>();
  /** Active runs that hold no schedule lease (`Forced`). */
  protected forced = new Set<string>();
  protected timer?: TimerHandle;
  protected running = false;
  protected stopping = false;
  protected ticking: Promise<void> | undefined;
  // Not the context of whoever wakes the loop later: that may hold a request, a trace or an open transaction.
  protected readonly loopContext = AsyncLocalStorage.snapshot();
  /** Database time of the last tick. */
  protected lastTickAt: number | undefined;
  /** Next occurrence of each `runOn: 'all'` schedule on this replica. */
  protected localNext = new Map<string, number | null>();
  /** Database time of the last finished reconcile pass. */
  protected reconciledAt: number | undefined;

  constructor(public readonly Options: SchedulerInstanceOptions = {}) {
    super();
    this.ReplicaId = Options.replicaId ?? defaultReplicaId();
  }

  public __checkInstance__(creationOptions: unknown[]): boolean {
    const other = (creationOptions?.[0] ?? {}) as SchedulerInstanceOptions;
    return (other.replicaId ?? defaultReplicaId()) === this.ReplicaId;
  }

  public async resolve(): Promise<void> {
    this.config = this.Registry.config;
    this.Leases = DI.resolve(LeaseStore, [this.ReplicaId]);
    this.Executor = DI.resolve(RunExecutor, [this.Leases]);
    const now = await this.Clock.sync();
    await this.Sync.sync(this.Registry.all(), now, { owner: this.Options.syncOwner !== false });
    await this.resolveQueue();
    INSTANCES.add(this);
    await super.resolve();
    if (this.config.enabled && this.Options.autoStart !== false) this.start();
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    INSTANCES.add(this);
    this.schedule(0);
  }

  public isStarted(): boolean {
    return this.running;
  }

  public wake(): void {
    if (this.running && !this.stopping) this.schedule(0);
  }

  public tickOnce(): Promise<void> {
    this.ticking ??= detached(this.loopContext, () => this.doTick()).finally(() => (this.ticking = undefined));
    return this.ticking;
  }

  public async idle(): Promise<void> {
    while (this.active.size) await Promise.all([...this.active.values()].map((h) => h.done));
  }

  public abortLocal(runId: string, reason: AbortReason): boolean {
    const h = this.active.get(runId);
    if (!h) return false;
    h.abort(reason);
    return true;
  }

  public isRunningLocally(runId: string): boolean {
    return this.active.has(runId);
  }

  public async stop(): Promise<void> {
    if (this.stopping) return this.idle();
    this.stopping = true;
    this.running = false;
    if (this.timer !== undefined) {
      this.Timers.clearTimeout(this.timer);
      this.timer = undefined;
    }
    await this.ticking?.catch(() => undefined);
    for (const h of this.active.values()) h.abort('shutdown');
    // each execution is bounded by shutdownGrace inside the executor
    await this.idle();
    // events of the last runs get a short chance to leave; a broker that hangs does not hold up the shutdown
    await this.Signals.drain(Math.min(this.config?.shutdownGrace ?? SIGNAL_DRAIN_MAX_MS, SIGNAL_DRAIN_MAX_MS));
    INSTANCES.delete(this);
  }

  public async dispose(): Promise<void> {
    await this.stop();
  }

  /**
   * DI disposes in reverse resolution order, so a queue service first resolved by an event send would
   * be disposed before this loop and drop the events of runs that end in stop().
   */
  protected async resolveQueue(): Promise<void> {
    try {
      await DI.resolve(QueueService);
    } catch (err) {
      this.Log.warn(err as Error, 'queue service could not be resolved; scheduler events may be lost');
    }
  }

  protected schedule(delayMs: number): void {
    if (this.timer !== undefined) this.Timers.clearTimeout(this.timer);
    this.timer = detached(this.loopContext, () =>
      this.Timers.setTimeout(() => {
        this.timer = undefined;
        void this.timerTick();
      }, delayMs),
    );
  }

  protected async timerTick(): Promise<void> {
    await this.tickOnce().catch((err) => this.Log.error(err as Error, 'scheduler tick failed'));
    const delay = await this.nextDelay().catch(() => this.config.tick);
    if (this.running && !this.stopping) this.schedule(delay);
  }

  /**
   * Time until the next instant after the last tick: a fire time (also of a local `runOn: 'all'`
   * occurrence), or a retry becoming claimable.
   * Instants the last tick already saw are not counted, so an item that is due but blocked (a
   * jitter window, a retry whose schedule lease another replica holds, a schedule this replica
   * does not know) is retried at the normal tick rate instead of in a tight loop.
   */
  protected async nextDelay(): Promise<number> {
    const tick = this.config.tick;
    const since = this.lastTickAt;
    if (since === undefined) return tick;
    const defs = this.Registry.all();
    const maxJitter = Math.max(0, ...defs.map((d) => d.jitterMs));
    const [rows, retry] = await Promise.all([
      ScheduleModel.where('Paused', false)
        .where('Orphaned', false)
        .whereNotNull('NextRunAt')
        .where('NextRunAt', '>', since - maxJitter)
        .where('NextRunAt', '<=', since + tick),
      RunModel.where('Status', 'retrying').where('NextAttemptAt', '>', since).orderBy('NextAttemptAt').first(),
    ]);
    const instants: number[] = [];
    for (const row of rows) {
      const def = this.Registry.find(row.Name);
      if (def && def.enabled && def.runOn === 'leader' && row.NextRunAt !== null)
        instants.push(fireTime(def, row.NextRunAt));
    }
    if (typeof retry?.NextAttemptAt === 'number') instants.push(retry.NextAttemptAt);
    for (const [name, due] of this.localNext) {
      const def = this.Registry.find(name);
      if (def && def.enabled && def.runOn === 'all' && due !== null) instants.push(fireTime(def, due));
    }
    const now = this.Clock.now();
    const until = instants.filter((t) => t > since).map((t) => t - now);
    return Math.max(0, Math.min(tick, ...until));
  }

  protected async doTick(): Promise<void> {
    if (this.stopping) return;
    const now = await this.Clock.sync();
    this.lastTickAt = now;
    await this.reconcile(now);
    await this.reapExpired(now);
    await this.fireDue(now);
    await this.claimQueued(now);
    await this.fireLocal(now);
    await this.Mirror.sync(now);
  }

  /** Per-tenant instances follow the active tenants every `reconcileInterval`; a pass stopped by its write budget continues on the next tick. */
  protected async reconcile(now: number): Promise<void> {
    if (this.Options.syncOwner === false) return;
    if (this.reconciledAt !== undefined && now - this.reconciledAt < this.config.tenancy.reconcileInterval) return;
    try {
      if (await this.Instances.reconcile(this.Registry.all(), now)) this.reconciledAt = now;
    } catch (err) {
      this.reconciledAt = now;
      this.Log.error(
        err as Error,
        'scheduler: the instances of per-tenant schedules could not follow the tenants; they stay as they are',
      );
    }
  }

  /** Runs of tenant instances on this replica stay below `scheduler.tenancy.concurrency`. */
  protected tenantSlotFree(): boolean {
    let running = 0;
    for (const h of this.active.values()) if (h.tenant !== GLOBAL_TENANT) running += 1;
    return running < this.config.tenancy.concurrency;
  }

  /**
   * A replica that cannot put a tenant's run in its tenant leaves tenant instances and runs due for one that can: no
   * tenant source, or the source says the hook that enters its tenants is not registered.
   */
  protected async mayRunTenant(): Promise<boolean> {
    if (!(await Promise.resolve(DI.resolve(ScheduleTenancy))).entersRuns()) return false;
    return this.tenantSlotFree();
  }

  /** `runOn: 'all'`: every replica fires from its own in-memory next occurrence, without the schedule lease. */
  protected async fireLocal(now: number): Promise<void> {
    const local = this.Registry.all().filter((d) => d.runOn === 'all' && d.enabled);
    if (local.length === 0) return;
    const halted = new Set(
      (
        await ScheduleModel.query()
          .where('Tenant', GLOBAL_TENANT)
          .whereIn(
            'Name',
            local.map((d) => d.name),
          )
      )
        .filter((r) => r.Paused || r.Orphaned)
        .map((r) => r.Name),
    );

    for (const def of local) {
      if (this.stopping) return;
      if (!this.localNext.has(def.name)) this.localNext.set(def.name, nextOccurrence(def.spec, now));
      const due = this.localNext.get(def.name);
      if (due === null || due === undefined || now < fireTime(def, due)) continue;
      // local schedules never catch up: the next one is the first after now
      this.localNext.set(def.name, nextOccurrence(def.spec, Math.max(due, now)));
      // a paused occurrence is dropped, like a paused leader schedule's (resume re-anchors on now)
      if (halted.has(def.name)) continue;

      if (this.runsScheduleLocally(def.name)) {
        await this.recordWithoutRunning(def, scheduleKey(def.name), 'skipped', due, now, 'overlap', null);
        continue;
      }
      const run = await this.createRun(def, scheduleKey(def.name), {
        status: 'running',
        trigger: 'schedule',
        scheduledAt: due,
        now,
        owned: true,
        forced: true,
      });
      this.launch(run, def);
    }
  }

  /**
   * A non-forced local run holds its instance's lease. Once that lease expires (a stalled heartbeat),
   * the database lets this replica take it again, so only this check keeps a second run out.
   */
  protected holdsScheduleLocally(key: ScheduleKey): boolean {
    for (const h of this.active.values()) {
      if (h.schedule === key.name && h.tenant === key.tenant && !this.forced.has(h.runId)) return true;
    }
    return false;
  }

  /** Any run of the global schedule on this replica, forced or not, its inline runs included. */
  protected runsScheduleLocally(schedule: string): boolean {
    for (const h of this.active.values()) if (h.schedule === schedule && h.tenant === GLOBAL_TENANT) return true;
    return this.Inline.isRunningLocally(schedule, this.ReplicaId);
  }

  /** Every path that claims a queued/retrying run for this process goes through this check first. */
  protected mayClaimLocally(run: RunModel): boolean {
    // e.g. reaped to `retrying` by another replica while the local executor is still in its grace period
    if (this.active.has(run.Id)) return false;
    // a manual run of a `runOn: 'all'` schedule is forced, but must not overlap this replica's own runs of it
    if (this.Registry.find(run.Schedule)?.runOn === 'all') return !this.runsScheduleLocally(run.Schedule);
    return run.Forced || !this.holdsScheduleLocally(runScheduleKey(run));
  }

  /**
   * For occurrences the application ran itself, e.g. in a start-up pass before `start()`: a due stored next run
   * moves to the schedule's next occurrence after now, without a run row. One still ahead is kept.
   * @returns false when nothing was due or a loop took the occurrence first
   */
  public async markHandled(name: string): Promise<boolean> {
    const def = this.Registry.get(name);
    this.Registry.assertGlobalInstance(name);
    const now = await this.Clock.sync();
    const due = (await ScheduleModel.where(scheduleRow(name)).first())?.NextRunAt ?? null;
    if (due === null || due > now) return false;

    const next = nextOccurrence(def.spec, now);
    // conditional like the loop's own claim, so whichever writes first decides and the occurrence runs at most once
    const moved = await ScheduleModel.update({ NextRunAt: next, UpdatedAt: now }).where(scheduleRow(name)).where('NextRunAt', due);
    if (moved.RowsAffected !== 1) return false;

    this.Log.info(
      `schedule ${name}: occurrence at ${new Date(due).toISOString()} marked handled by the application; next run ${
        next === null ? 'none' : new Date(next).toISOString()
      }`,
    );
    return true;
  }

  /** Claims a queued or retrying run with the normal lease rules and executes it in this process. */
  public async runLocally(runId: string): Promise<boolean> {
    if (this.stopping) return false;
    const now = await this.Clock.sync();
    const run = await RunModel.where('Id', runId).first();
    if (!run || (run.Status !== 'queued' && run.Status !== 'retrying')) return false;
    const def = this.Registry.find(run.Schedule);
    if (!def) return false;
    if (run.CancelRequested && !this.active.has(run.Id)) {
      await this.endCancelled(run, def, now);
      return false;
    }
    if (!this.mayClaimLocally(run) || !(await this.Leases.claimRun(run, now))) return false;
    this.launch(run, def);
    return true;
  }

  protected async fireDue(now: number): Promise<void> {
    const rows = await ScheduleModel.where('Paused', false)
      .where('Orphaned', false)
      .whereNotNull('NextRunAt')
      .where('NextRunAt', '<=', now);
    for (const row of rows) {
      if (this.stopping) return;
      const def = this.Registry.find(row.Name);
      if (!def || !def.enabled || def.runOn !== 'leader' || row.NextRunAt === null) continue;
      // a row of the other kind is orphaned by the next sync; until then it must not fire
      if ((def.tenancy === 'each') !== (row.Tenant !== GLOBAL_TENANT)) continue;
      if (now < fireTime(def, row.NextRunAt)) continue;
      // a tenant instance waits for a free slot: its row stays due for a later tick or another replica
      if (row.Tenant !== GLOBAL_TENANT && !(await this.mayRunTenant())) continue;
      await this.fireOccurrence(def, { name: row.Name, tenant: row.Tenant }, row.NextRunAt, now);
    }
  }

  protected async fireOccurrence(
    def: ScheduleDefinition,
    key: ScheduleKey,
    expected: number,
    now: number,
  ): Promise<void> {
    const plan = planOccurrence(def, expected, now);
    const input: OccurrenceInput = {
      name: key.name,
      tenant: key.tenant,
      expectedNextRunAt: expected,
      nextRunAt: plan.next,
      now,
    };

    if (plan.kind === 'run' && !this.holdsScheduleLocally(key) && (await this.Leases.tryClaimOccurrence(input))) {
      const message = plan.skipped ? `caught up; ${missedCount(plan)} earlier occurrence(s) were not run` : null;
      const run = await this.createRun(def, key, {
        status: 'running',
        trigger: plan.trigger,
        scheduledAt: plan.scheduledAt,
        now,
        owned: true,
        message,
      });
      this.launch(run, def);
      return;
    }

    await this.onNotClaimed(def, key, plan, input);
  }

  protected async onNotClaimed(
    def: ScheduleDefinition,
    key: ScheduleKey,
    plan: OccurrencePlan,
    input: OccurrenceInput,
  ): Promise<void> {
    // a catch-up occurrence waits for the lease instead of being skipped
    if (plan.kind === 'run' && plan.trigger === 'catch-up') return;
    // the replica that advances NextRunAt owns the decision for this occurrence
    if (!(await this.Leases.advanceOccurrence(input))) return;

    if (plan.kind === 'misfire') {
      const message = `missed ${missedCount(plan)} occurrence(s)`;
      await this.recordWithoutRunning(def, key, 'misfired', plan.scheduledAt, input.now, 'misfire', message);
      return;
    }

    const running = await this.runningRunId(key);
    if (def.overlap === 'queue' && !(await this.hasQueued(key))) {
      const run = await this.createRun(def, key, {
        status: 'queued',
        trigger: plan.trigger,
        scheduledAt: plan.scheduledAt,
        now: input.now,
        owned: false,
        reason: 'overlap',
        message: running ? `queued behind run ${running}` : null,
      });
      await this.Events.write(run, 1, { type: 'status', status: 'queued', reason: 'overlap' });
      return;
    }

    await this.recordWithoutRunning(def, key, 'skipped', plan.scheduledAt, input.now, 'overlap', running);
  }

  protected async hasQueued(key: ScheduleKey): Promise<boolean> {
    return Number(await RunModel.count((b) => b.where(runsOf(key)).where('Status', 'queued'))) > 0;
  }

  protected async runningRunId(key: ScheduleKey): Promise<string | null> {
    const r = await RunModel.query()
      .where(runsOf(key))
      .where('Status', 'running')
      .orderByDescending('StartedAt')
      .first();
    return r?.Id ?? null;
  }

  protected async recordWithoutRunning(
    def: ScheduleDefinition,
    key: ScheduleKey,
    status: 'skipped' | 'misfired',
    scheduledAt: number,
    now: number,
    reason: string,
    detail: string | null,
  ): Promise<void> {
    const message = status === 'skipped' && detail ? `run ${detail} was still in progress` : detail;
    const run = await this.createRun(def, key, {
      status,
      trigger: 'schedule',
      scheduledAt,
      now,
      owned: false,
      reason,
      message,
      finished: true,
    });
    await this.Events.write(run, 1, { type: 'status', status, reason });
    await this.Finalizer.finalized({ run, def, status, error: null, now, countsAsFailure: false });
  }

  protected createRun(def: ScheduleDefinition, key: ScheduleKey, o: NewRun): Promise<RunModel> {
    return RunModel.create({
      Id: uuidv4(),
      Schedule: def.name,
      Tenant: runTenantOf(key),
      Trigger: o.trigger,
      TriggeredBy: null,
      ParentRunId: null,
      Params: null,
      Status: o.status,
      Reason: o.reason ?? null,
      Attempt: 1,
      MaxAttempts: automaticRetry(def)?.attempts ?? 1,
      NextAttemptAt: null,
      ScheduledAt: o.scheduledAt,
      CreatedAt: o.now,
      StartedAt: o.owned ? o.now : null,
      FinishedAt: o.finished ? o.now : null,
      UpdatedAt: o.now,
      Progress: 0,
      CurrentStep: null,
      Message: o.message ?? null,
      JobId: null,
      LeaseOwner: o.owned ? this.Leases.ReplicaId : null,
      LeaseUntil: o.owned ? o.now + this.Leases.LeaseTtl : null,
      CancelRequested: false,
      Forced: o.forced ?? false,
      ResumeFrom: null,
    });
  }

  protected async claimQueued(now: number): Promise<void> {
    // oldest first, one claim attempt per instance per tick keeps queued runs in order
    const tried = new Set<string>();
    // a page skips the global schedules already paged, so one schedule's long queue cannot hide the others; the
    // cursor moves past the runs that stayed queued (a held lease, a full replica), so no page is read twice
    const paged: string[] = [];
    let after: RunModel | undefined;
    for (;;) {
      const page = await this.dueRuns(now, paged, after);
      for (const run of page) {
        if (this.stopping) return;
        await this.tryClaimQueued(run, now, tried);
      }
      if (page.length < CLAIM_PAGE_SIZE) return;
      for (const run of page) if (run.Tenant === null && !paged.includes(run.Schedule)) paged.push(run.Schedule);
      after = page[page.length - 1];
    }
  }

  protected async tryClaimQueued(run: RunModel, now: number, tried: Set<string>): Promise<void> {
    // a handle still in its grace period ends the attempt itself first
    if (run.CancelRequested && !this.active.has(run.Id)) {
      await this.endCancelled(run, this.Registry.find(run.Schedule), now);
      return;
    }
    if (!run.Forced) {
      const instance = instanceId(runScheduleKey(run));
      if (tried.has(instance)) return;
      tried.add(instance);
    }
    if (run.Tenant !== null && !(await this.mayRunTenant())) return;
    if (!this.mayClaimLocally(run)) return;
    const def = this.Registry.find(run.Schedule);
    if (!def) return;
    if (await this.Leases.claimRun(run, now)) this.launch(run, def);
  }

  protected async dueRuns(now: number, skipSchedules: string[], after?: RunModel): Promise<RunModel[]> {
    const due = RunModel.query()
      .whereIn('Status', ['queued', 'retrying'])
      .where(function (this: IWhereBuilder<unknown>) {
        // a cancelled retry ends now, not when its backoff is over
        this.whereNull('NextAttemptAt').orWhere('NextAttemptAt', '<=', now).orWhere('CancelRequested', true);
      });
    if (skipSchedules.length) due.whereNotIn('Schedule', skipSchedules);
    if (after) {
      const { CreatedAt, Id } = after;
      due.where(function (this: IWhereBuilder<unknown>) {
        this.where('CreatedAt', '>', CreatedAt).orWhere(function (this: IWhereBuilder<unknown>) {
          this.where('CreatedAt', CreatedAt).where('Id', '>', Id);
        });
      });
    }
    return await due.orderBy('CreatedAt').orderBy('Id').take(CLAIM_PAGE_SIZE);
  }

  /**
   * A run cancelled while `running` that became claimable again (the cancel reached neither its
   * holder nor the decision that made it `retrying`) ends here instead of starting another attempt.
   */
  protected async endCancelled(run: RunModel, def: ScheduleDefinition | undefined, now: number): Promise<void> {
    await abortWaitingRun(run, now, { events: this.Events, finalizer: this.Finalizer, log: this.Log, def });
  }

  protected expiryDecision(
    run: RunModel,
    def: ScheduleDefinition | undefined,
    now: number,
  ): RunExpiry & { countsAsFailure: boolean } {
    // a cancel the dead holder never saw: the user's decision, not a failure of the schedule
    if (run.CancelRequested)
      return { status: 'aborted', reason: 'cancelled', nextAttemptAt: null, countsAsFailure: false };
    const f = decideAfterFailure({
      retry: automaticRetry(def),
      emit: !!def?.emit,
      attempt: run.Attempt,
      maxAttempts: run.MaxAttempts,
      error: new RunAbortedError('lease-expired'),
      abortReason: 'lease-expired',
    });
    if (f.status === 'retrying') {
      return { status: 'retrying', reason: 'lease-expired', nextAttemptAt: now + f.delayMs, countsAsFailure: false };
    }
    return { status: f.status, reason: 'lease-expired', nextAttemptAt: null, countsAsFailure: f.countsAsFailure };
  }

  protected async reapExpired(now: number): Promise<void> {
    const expired = await RunModel.where('Status', 'running').where('LeaseUntil', '<', now).take(50);
    for (const run of expired) {
      // a local run with a stalled heartbeat aborts itself once its heartbeat reports the lease lost
      if (this.active.has(run.Id)) continue;
      const def = this.Registry.find(run.Schedule);
      const next = this.expiryDecision(run, def, now);
      if (!(await this.Leases.expireRun(run, now, next))) continue;

      const error =
        next.reason === 'cancelled'
          ? null
          : toStructuredError(new RunAbortedError('lease-expired'), { attempt: run.Attempt, occurredAt: now });
      await journalAttemptEnd(
        run,
        {
          now,
          status: next.status,
          reason: next.reason,
          error,
          attemptStatus: next.status === 'retrying' ? 'failed' : next.status,
        },
        this.Events,
        this.Log,
      );
      Object.assign(run, { Status: next.status, Reason: next.reason, NextAttemptAt: next.nextAttemptAt });
      await this.Finalizer.finalized({
        run,
        def,
        status: next.status,
        error,
        now,
        countsAsFailure: next.countsAsFailure,
        nextAttemptAt: next.nextAttemptAt,
      });
    }
  }

  protected launch(run: RunModel, def: ScheduleDefinition): void {
    const handle = this.Executor.start(run, def);
    this.active.set(run.Id, handle);
    if (run.Forced) this.forced.add(run.Id);
    void handle.done.finally(() => {
      if (this.active.get(run.Id) === handle) {
        this.active.delete(run.Id);
        this.forced.delete(run.Id);
      }
      this.wake();
    });
  }
}
