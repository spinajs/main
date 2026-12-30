import { SpanStatusCode } from '@opentelemetry/api';
import { AsyncService, Autoinject, Container, Injectable, LazyInject, NewInstance, type IContainer } from '@spinajs/di';
import { Clock, DbClock, FaultInjector, Heartbeat } from '@spinajs/durable';
import { isCrash } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { tryStringify } from '@spinajs/util';
import type { CompensationResult } from './compensation-pass.js';
import { ActivationContext, type ActivationInit, type Park } from './context.js';
import { isTerminal, type SerializedError, type WorkflowStatus } from './contract.js';
import { LeaseLostError, NonDeterminismError, serializeError, type AbortReason } from './errors.js';
import { Journal } from './journal.js';
import { instanceSnapshot, WorkflowLifecycle } from './lifecycle.js';
import { WorkflowInstanceModel } from './models/WorkflowInstanceModel.js';
import { WorkflowRegistry, type RegisteredWorkflow } from './registry.js';
import type { InstanceStore } from './store.js';
import { instanceRef, WorkflowTenancy } from './tenancy.js';
import { withActivationSpan } from './tracing.js';
import type { WorkflowConfig } from './workflow-config.js';

type Outcome = { kind: 'ok'; value: unknown } | { kind: 'error'; error: unknown } | { kind: 'aborted' };
type Patch = Partial<WorkflowInstanceModel>;
/** `release`: no status write, only the fenced release (0 rows after a takeover, the row freed at once otherwise); `discard`: a dead replica writes and releases nothing. */
type Decision = { kind: 'write'; patch: Patch } | { kind: 'release' } | { kind: 'discard' };

interface Signals {
  run: AbortSignal;
  /** Outlives a cancel and the instance deadline, which must not cut a compensation pass short. */
  compensation: AbortSignal;
}

export interface Activation {
  abort(reason: AbortReason): void;
  /** Rejects only with a crash; any other error of the runner's own is logged. */
  done: Promise<void>;
}

const PARKED = new Set(['running', 'sleeping', 'waiting']);
const INTERRUPTION_REASON = { fail: 'fail', timeout: 'timeout', nondeterminism: 'non-determinism' } as const;
const STOPS_COMPENSATION = new Set<AbortReason>(['lease-lost', 'crashed', 'journal-failed', 'shutdown']);
/** A run that no longer matches its journal cannot tell which steps it took; a failed pass is resumed by retry(). */
const UNCOMPENSATED = new Set<string>([INTERRUPTION_REASON.nondeterminism, 'compensation-failed']);
/** Every instance `Reason` the engine writes itself; any other is the text a caller gave `WorkflowService.cancel()`. */
export const WORKFLOW_ENGINE_REASONS: ReadonlySet<string> = new Set([...Object.values(INTERRUPTION_REASON), 'error', 'compensation-failed', 'cancelled']);

/** Runs one claimed instance until it ends, parks or loses its lease; which instance and when is the engine's business. */
@NewInstance()
@Injectable()
export class ActivationRunner extends AsyncService {
  @Logger('WORKFLOW')
  protected Log: Log;

  @Autoinject(Container)
  protected Container: IContainer;

  @Autoinject(WorkflowRegistry)
  protected Registry: WorkflowRegistry;

  @Autoinject(DbClock)
  protected Clock: DbClock;

  @Autoinject(Clock)
  protected Timers: Clock;

  @Autoinject(FaultInjector)
  protected Faults: FaultInjector;

  @Autoinject(WorkflowLifecycle)
  protected Lifecycle: WorkflowLifecycle;

  @LazyInject(WorkflowTenancy)
  protected Tenancy: WorkflowTenancy;

  /**
   * `config`: a copy, because an activation may outlive the container, whose `@Config` then throws. `onCrash`: aborts
   * every activation of the replica.
   */
  constructor(
    protected readonly store: InstanceStore,
    protected readonly config: WorkflowConfig,
    protected readonly outboxReady: boolean,
    protected readonly onCrash: () => void,
  ) {
    super();
  }

  /** The store's owner must hold the lease of `instanceId` under `epoch`, taken at `claimedAt`. */
  public start(instanceId: string, epoch: number, claimedAt: number): Activation {
    const run = new AbortController();
    const compensation = new AbortController();
    const abort = (reason: AbortReason): void => {
      if (!run.signal.aborted) run.abort(reason);
      if (STOPS_COMPENSATION.has(reason) && !compensation.signal.aborted) compensation.abort(reason);
    };
    const done = this.activate(instanceId, epoch, claimedAt, { run: run.signal, compensation: compensation.signal }, abort).catch((err: unknown) => {
      if (isCrash(err)) throw err;
      this.Log.error({ instanceId, error: err }, 'workflow instance ${instanceId}: activation failed inside the engine');
    });
    return { abort, done };
  }

  /** Rejects with the error that crashed the activation, once it has stopped. */
  protected async activate(instanceId: string, epoch: number, claimedAt: number, signals: Signals, abort: (reason: AbortReason) => void): Promise<void> {
    const row = await WorkflowInstanceModel.where('Id', instanceId).onPrimary().first();
    const definition = row ? this.Registry.find(row.Workflow, row.Version) : undefined;
    if (!row || !definition) {
      await this.store.release(instanceId, epoch);
      return;
    }
    return this.Tenancy.aroundActivation(instanceRef(row), () => this.activateRow(instanceId, row, definition, epoch, claimedAt, signals, abort));
  }

  /** One activation of a loaded instance, inside its tenant: the span, the run pass and every compensation. */
  protected activateRow(
    instanceId: string,
    row: WorkflowInstanceModel,
    definition: RegisteredWorkflow,
    epoch: number,
    claimedAt: number,
    signals: Signals,
    abort: (reason: AbortReason) => void,
  ): Promise<void> {
    return withActivationSpan(row, async (span) => {
      const journal = await Journal.load(instanceId);
      const deadline = definition.timeoutMs === null ? null : row.CreatedAt + definition.timeoutMs;
      // a compensation pass, and a compensated cancel or a timeout found at claim of a run with compensable steps,
      // replay run() only to collect the compensations of the steps already taken (D6)
      const expired = deadline !== null && this.Clock.now() >= deadline;
      const collect = row.Status === 'compensating' || (journal.compensable().length > 0 && (row.CancelRequested ? this.config.compensateOnCancel : expired));
      const init: ActivationInit = {
        instance: row,
        definition,
        journal,
        store: this.store,
        epoch,
        config: this.config,
        signal: collect ? signals.compensation : signals.run,
        outboxReady: this.outboxReady,
        deadline: collect ? null : deadline,
        mode: collect ? 'collect' : 'run',
        onLeaseLost: () => abort('lease-lost'),
        onCrash: this.onCrash,
        onJournalFailed: (err, what = 'a journal row could not be written', fields) => {
          this.Log.error({ ...fields, instanceId, error: err }, `workflow instance \${instanceId}: ${what}; the activation is abandoned and replays later`);
          abort('journal-failed');
        },
      };
      const ctx = this.Container.resolve(ActivationContext, [init]);
      const heartbeat = this.heartbeat(ctx, claimedAt, abort);
      signals.compensation.addEventListener(
        'abort',
        () => {
          if (signals.compensation.reason === 'crashed') void heartbeat.stop(0);
        },
        { once: true },
      );
      heartbeat.start();
      let decision: Decision;
      try {
        decision = this.alive(ctx, signals, await this.runPass(row, ctx, definition, journal, signals, abort));
        // under the heartbeat: a compensation longer than leaseTtl keeps the lease, so no other replica runs it again (D6)
        if (decision.kind === 'write' && this.compensates(row, ctx, decision.patch)) decision = this.alive(ctx, signals, await this.compensation(row, ctx, decision.patch, signals));
      } finally {
        await heartbeat.stop(this.config.shutdownGrace);
      }
      await this.finish(row, ctx, decision);
      if (decision.kind === 'write' && decision.patch.Status === 'failed') {
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'failed' });
      }
      if (ctx.writer.crashError !== undefined) throw ctx.writer.crashError as Error;
    });
  }

  /** A crash elsewhere on this replica may come after a cancel, which the run signal keeps as its reason. */
  protected alive(ctx: ActivationContext, signals: Signals, decision: Decision): Decision {
    return ctx.crashed || signals.compensation.reason === 'crashed' ? { kind: 'discard' } : decision;
  }

  /** Runs run(), or replays it to collect compensations, and decides what it ended with. */
  protected async runPass(row: WorkflowInstanceModel, ctx: ActivationContext, definition: RegisteredWorkflow, journal: Journal, signals: Signals, abort: (reason: AbortReason) => void): Promise<Decision> {
    if (row.CancelRequested && row.Status !== 'compensating') abort('cancelled');
    if (ctx.mode === 'collect') {
      await this.collect(ctx, definition, signals.compensation);
      return this.collected(ctx, signals.compensation, await this.original(row, ctx));
    }
    let outcome: Outcome = { kind: 'aborted' };
    if (row.CancelRequested) return this.decide(row, ctx, journal, outcome, signals.run);
    if (ctx.deadline !== null && this.Clock.now() >= ctx.deadline) ctx.expire();
    else {
      const disarm = this.expireAt(ctx, ctx.deadline, abort);
      try {
        outcome = await this.execute(ctx, definition, signals.run);
      } finally {
        disarm();
      }
    }
    return this.decide(row, ctx, journal, outcome, signals.run);
  }

  /**
   * Ends once every compensable step registered, when run() settles, or at the cap: a replay awaiting something
   * outside the workflow must not hold the instance, and the pass then refuses the incomplete set.
   */
  protected async collect(ctx: ActivationContext, definition: RegisteredWorkflow, signal: AbortSignal): Promise<void> {
    if (ctx.compensations.missing().length === 0) return;
    const handle = this.Timers.setTimeout(() => ctx.endCollect(), Math.max(this.config.leaseTtl, this.config.shutdownGrace));
    try {
      await this.execute(ctx, definition, signal);
    } finally {
      this.Timers.clearTimeout(handle);
    }
  }

  /** What a collecting activation compensates for: the stored failure or cancel, a cancel or a timeout found at claim. */
  protected async original(row: WorkflowInstanceModel, ctx: ActivationContext): Promise<Patch> {
    const now = this.Clock.now();
    if (row.Status === 'compensating') return { Status: row.CancelRequested ? 'cancelled' : 'failed', Reason: row.Reason, Error: row.Error, WakeAt: null, WaitingFor: null, FinishedAt: now };
    if (row.CancelRequested) return this.cancelled(row.Id, now);
    return this.failure(INTERRUPTION_REASON.timeout, serializeError(ctx.expire()), now);
  }

  protected collected(ctx: ActivationContext, signal: AbortSignal, original: Patch): Decision {
    if (signal.aborted) return { kind: 'release' };
    const i = ctx.interruption;
    // the code changed under the instance: the collected compensations may not be all the steps it took
    if (i?.kind === 'nondeterminism') return this.compensationFailed(serializeError(i.error), original, this.Clock.now());
    return { kind: 'write', patch: original };
  }

  protected compensates(row: WorkflowInstanceModel, ctx: ActivationContext, patch: Patch): boolean {
    if (!ctx.mayCompensate() || UNCOMPENSATED.has(patch.Reason ?? '')) return false;
    if (row.Status === 'compensating' || patch.Status === 'failed') return true;
    return patch.Status === 'cancelled' && this.config.compensateOnCancel;
  }

  /** Marks the instance compensating, so a crash resumes the pass, then runs it. */
  protected async compensation(row: WorkflowInstanceModel, ctx: ActivationContext, original: Patch, signals: Signals): Promise<Decision> {
    // a step the deadline or a cancel aborted may still commit: collect it, then refuse what commits later
    if (ctx.mode === 'run' && signals.run.aborted) await this.bounded(ctx.drain(), this.config.compensationTimeout);
    ctx.writer.seal();
    if (signals.compensation.aborted) return { kind: 'release' };
    const missing = ctx.compensations.missing();
    if (missing.length > 0) {
      const message = `the run did not reach the compensable steps '${missing.slice(0, 3).join("', '")}' again; compensating the others alone would leave them in place`;
      return this.compensationFailed({ name: 'WorkflowCompensationIncomplete', message }, original, this.Clock.now());
    }
    if (ctx.compensations.registered.length === 0) return { kind: 'write', patch: original };
    if (row.Status !== 'compensating') {
      try {
        const patch: Patch = { Status: 'compensating', Reason: original.Reason ?? null, Error: original.Error ?? null, CancelRequested: original.Status === 'cancelled' };
        await this.store.update(row.Id, ctx.epoch, { ...patch, WakeAt: null, WaitingFor: null, UpdatedAt: this.Clock.now() });
      } catch (err) {
        if (err instanceof LeaseLostError) return { kind: 'release' };
        throw err;
      }
    }
    return this.passed(await ctx.compensations.run(signals.compensation), original);
  }

  protected passed(result: CompensationResult, original: Patch): Decision {
    const now = this.Clock.now();
    switch (result.kind) {
      case 'done':
        return { kind: 'write', patch: { Status: original.Status === 'cancelled' ? 'cancelled' : 'compensated', Reason: original.Reason ?? null, Error: original.Error ?? null, WakeAt: null, WaitingFor: null, FinishedAt: now } };
      case 'park':
        return { kind: 'write', patch: { Status: 'compensating', WakeAt: result.wakeAt } };
      case 'failed':
        return this.compensationFailed(result.error, original, now);
      default:
        return { kind: 'release' };
    }
  }

  /** The failure being compensated for travels in `details`, so retry() can put it back. */
  protected compensationFailed(error: SerializedError, original: Patch, now: number): Decision {
    return this.failed('compensation-failed', { ...error, details: { original: original.Error ?? null, originalReason: original.Reason ?? null } }, now);
  }

  /** A step still running at the deadline must not let the instance end `completed`. */
  protected expireAt(ctx: ActivationContext, deadline: number | null, abort: (reason: AbortReason) => void): () => void {
    if (deadline === null) return () => undefined;
    const handle = this.Timers.setTimeout(() => {
      ctx.expire();
      abort('timeout');
    }, deadline - this.Clock.now());
    return () => this.Timers.clearTimeout(handle);
  }

  protected async execute(ctx: ActivationContext, definition: RegisteredWorkflow, signal: AbortSignal): Promise<Outcome> {
    const workflow = await Promise.resolve(this.Container.resolve(definition.target));
    // a synchronous throw from run() is a rejected run like any other
    const work = new Promise<unknown>((resolve) => resolve(ctx.enter(() => workflow.run(ctx))));
    ctx.observe(work);
    const outcome = await this.settle(work, signal, ctx.suspended, ctx.mode === 'run');
    if (outcome.kind === 'error' && isCrash(outcome.error)) ctx.writer.crash(outcome.error);
    if (signal.aborted) await this.bounded(ctx.drain());
    else await ctx.drain();
    return outcome;
  }

  /**
   * After an abort or a park, `run()` gets `shutdownGrace` to settle: one awaiting a promise that never settles cannot
   * hold the lease. A collecting replay does not wait: nothing registers once it ended.
   */
  protected async settle(work: Promise<unknown>, signal: AbortSignal, parked: Promise<void>, grace: boolean): Promise<Outcome> {
    const guarded = work.then(
      (value): Outcome => ({ kind: 'ok', value }),
      (error): Outcome => ({ kind: 'error', error }),
    );
    const aborted = new Promise<'aborted'>((resolve) => {
      if (signal.aborted) return resolve('aborted');
      signal.addEventListener('abort', () => resolve('aborted'), { once: true });
    });
    const first = await Promise.race([guarded, aborted, parked.then(() => 'aborted' as const)]);
    if (first !== 'aborted' || !grace) return first === 'aborted' ? { kind: 'aborted' } : first;
    const ac = new AbortController();
    const late = await Promise.race([guarded, this.Timers.sleep(this.config.shutdownGrace, ac.signal).then(() => null)]);
    ac.abort();
    return late ?? { kind: 'aborted' };
  }

  protected async bounded(work: Promise<unknown>, ms = this.config.shutdownGrace): Promise<void> {
    const ac = new AbortController();
    await Promise.race([work.catch(() => undefined), this.Timers.sleep(ms, ac.signal)]);
    ac.abort();
  }

  protected heartbeat(ctx: ActivationContext, claimedAt: number, abort: (reason: AbortReason) => void): Heartbeat {
    const { instanceId, epoch } = ctx;
    const target = this.store.target(instanceId);
    const ttl = this.config.leaseTtl;
    const renewEveryMs = Math.floor(ttl / 3);
    return new Heartbeat({
      timers: this.Timers,
      now: () => this.Clock.now(),
      intervalMs: renewEveryMs,
      renewEveryMs,
      leaseTtlMs: ttl,
      leaseStartedAt: claimedAt,
      needsFlush: () => false,
      renew: async () => {
        await this.Faults.point('workflow.lease-renew', { instanceId, replicaId: this.store.owner });
        if (!(await this.store.lease.renew(target, this.store.owner, epoch, ttl, this.Clock.now()))) return { ok: false, cancelRequested: false };
        const row = await WorkflowInstanceModel.where('Id', instanceId).onPrimary().first();
        return { ok: true, cancelRequested: !!row?.CancelRequested };
      },
      onLost: () => abort('lease-lost'),
      onCancel: () => abort('cancelled'),
      onError: (err) => {
        if (isCrash(err)) ctx.writer.crash(err);
        else this.Log.warn({ instanceId, error: err }, 'workflow instance ${instanceId}: lease renewal failed');
      },
    });
  }

  /** Only the fenced status write and the release: everything that takes time ran under the heartbeat. */
  protected async finish(row: WorkflowInstanceModel, ctx: ActivationContext, decision: Decision): Promise<void> {
    if (decision.kind === 'discard') return;
    let ended: { status: WorkflowStatus; reason: string | null } | undefined;
    try {
      if (decision.kind === 'write') {
        await this.store.update(row.Id, ctx.epoch, { ...decision.patch, Attempt: row.Attempt + 1, UpdatedAt: this.Clock.now() });
        const status = decision.patch.Status;
        // parked statuses are written here too; only an instance that ended is told
        if (status !== undefined && isTerminal(status)) ended = { status, reason: decision.patch.Reason ?? null };
        if (PARKED.has(decision.patch.Status as string)) await this.wakeIfCancelled(row.Id, ctx.epoch);
      }
      await this.store.release(row.Id, ctx.epoch);
    } catch (err) {
      if (!(err instanceof LeaseLostError)) throw err;
      this.Log.warn({ instanceId: row.Id, error: err }, 'workflow instance ${instanceId}: the lease was lost before the activation was recorded');
    }
    if (ended) await this.Lifecycle.tell({ type: 'instance.finished', instance: instanceSnapshot(row), ...ended });
  }

  /** A cancel() that landed while this activation parked set WakeAt, which the park just overwrote. */
  protected async wakeIfCancelled(instanceId: string, epoch: number): Promise<void> {
    await WorkflowInstanceModel.update({ WakeAt: this.Clock.now() }).where(this.store.fence(instanceId, epoch)).where('CancelRequested', true);
  }

  protected async decide(row: WorkflowInstanceModel, ctx: ActivationContext, journal: Journal, outcome: Outcome, signal: AbortSignal): Promise<Decision> {
    const reason = ctx.crashed ? 'crashed' : signal.aborted ? (signal.reason as AbortReason) : undefined;
    // a dead replica writes and releases nothing: its lease expires on its own
    if (reason === 'crashed') return { kind: 'discard' };
    // an abandoned activation writes no status; the fenced release affects 0 rows after a takeover and otherwise
    // frees the row at once, so a self-detected expiry never waits out the TTL a second time
    if (reason === 'lease-lost' || reason === 'journal-failed') return { kind: 'release' };
    const now = this.Clock.now();
    const i = ctx.interruption;
    if (i && i.kind !== 'park') return this.failed(INTERRUPTION_REASON[i.kind], serializeError(i.error), now);
    if (reason === 'shutdown') return { kind: 'release' };
    if (reason === 'cancelled') return { kind: 'write', patch: await this.cancelled(row.Id, now) };
    if (i?.kind === 'park') return { kind: 'write', patch: this.parked(i.park, ctx.deadline) };
    if (outcome.kind === 'ok') return this.completed(outcome.value, journal, now);
    if (outcome.kind === 'error') return this.failed('error', serializeError(outcome.error), now);
    return { kind: 'release' };
  }

  /** A sleep or a backoff past the instance deadline wakes at the deadline, which then fails the instance. */
  protected parked(park: Park, deadline: number | null): Patch {
    let wakeAt = park.wakeAt;
    if (deadline !== null) wakeAt = wakeAt === null ? (park.status === 'running' ? null : deadline) : Math.min(wakeAt, deadline);
    return { Status: park.status, WakeAt: wakeAt, WaitingFor: park.waitingFor };
  }

  protected completed(value: unknown, journal: Journal, now: number): Decision {
    // the journal recorded a step this code returned without asking for: the code changed under the instance
    const unvisited = journal.unvisited();
    if (unvisited.length > 0) {
      const error = new NonDeterminismError(`the run ended without asking for '${unvisited.slice(0, 3).join("', '")}', which the journal recorded`);
      return this.failed(INTERRUPTION_REASON.nondeterminism, serializeError(error), now);
    }
    const json = value === undefined ? 'null' : tryStringify(value);
    if (json === undefined) return this.failed('error', { name: 'WorkflowResultInvalid', message: 'the workflow returned a value that is not JSON-serializable' }, now);
    const bytes = Buffer.byteLength(json);
    if (bytes > this.config.maxStepResultBytes) {
      return this.failed('error', { name: 'WorkflowResultInvalid', message: `the workflow returned ${bytes} bytes of JSON, over workflow.maxStepResultBytes (${this.config.maxStepResultBytes})` }, now);
    }
    return { kind: 'write', patch: { Status: 'completed', Result: JSON.parse(json) as unknown, Reason: null, Error: null, WakeAt: null, WaitingFor: null, FinishedAt: now } };
  }

  protected failed(reason: string, error: SerializedError, now: number): Decision {
    return { kind: 'write', patch: this.failure(reason, error, now) };
  }

  protected failure(reason: string, error: SerializedError, now: number): Patch {
    return { Status: 'failed', Reason: reason, Error: error, WakeAt: null, WaitingFor: null, FinishedAt: now };
  }

  /** `cancel()` may have stored its reason after this activation read the row. */
  protected async cancelled(instanceId: string, now: number): Promise<Patch> {
    const fresh = await WorkflowInstanceModel.where('Id', instanceId).onPrimary().first();
    return { Status: 'cancelled', Reason: fresh?.Reason ?? 'cancelled', WakeAt: null, WaitingFor: null, FinishedAt: now };
  }
}
