import { AsyncLocalStorage } from 'node:async_hooks';
import { Autoinject, Injectable, LazyInject, NewInstance, SyncService } from '@spinajs/di';
import { Clock, computeBackoff, DbClock, FaultInjector, isRetryable, type FaultPointName, type NormalizedRetry, type RetryPolicyOptions } from '@spinajs/durable';
import { tryStringify } from '@spinajs/util';
import { InvalidArgument, InvalidOperation, isCrash } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { QueueService, type QueueEvent, type QueueJob } from '@spinajs/queue';
import { markSpanErrorType, SpinaAttr, withSpan } from '@spinajs/tracing';
import { v5 as uuidv5 } from 'uuid';
import type { CompensationContext, SerializedError, StepKind, StepMeta, StepStatus, WaitForEventOptions, WorkflowAllOptions, WorkflowContext, WorkflowEvent, WorkflowStepOptions } from './contract.js';
import { wholeDuration } from './duration.js';
import { LeaseLostError, NonDeterminismError, serializeError, WorkflowAborted, WorkflowCompensationTimeout, WorkflowFailure, WorkflowNestingError, WorkflowOutboxNotConfigured, WorkflowStepFailed, WorkflowStepResultTooLarge, WorkflowSuspended, WorkflowTimeout, type AbortReason } from './errors.js';
import { nextMacrotask, ReplayGate } from './gate.js';
import { eventNameProblem, identifierProblem } from './identifier.js';
import { COMPENSATION_SEQ_BASE, type Journal, type StepRow } from './journal.js';
import { instanceSnapshot, WorkflowLifecycle, type WorkflowLifecycleEvent } from './lifecycle.js';
import { Lineage } from './lineage.js';
import { WorkflowEventModel } from './models/WorkflowEventModel.js';
import { normalizeRetry, unitHash } from './policy.js';
import type { WorkflowInstanceModel } from './models/WorkflowInstanceModel.js';
import type { RegisteredWorkflow } from './registry.js';
import { SignalAuthorizer } from './signals.js';
import { scopedWorkflowDriver } from './sql.js';
import type { InstanceStore, StepWrite } from './store.js';
import type { WorkflowConfig } from './workflow-config.js';

export interface Park {
  status: 'running' | 'sleeping' | 'waiting';
  wakeAt: number | null;
  waitingFor: string | null;
}

export type Interruption = { kind: 'park'; park: Park } | { kind: 'fail'; error: WorkflowFailure } | { kind: 'timeout'; error: Error } | { kind: 'nondeterminism'; error: NonDeterminismError };

export interface RegisteredCompensation {
  /** The key of the step it undoes. */
  key: string;
  /** Its journal row's Id. */
  id: number;
  name: string;
  /** The step's `Meta.order`: compensations run newest first, in the same order on every replay. */
  order: number;
  retry: NormalizedRetry;
  run: (ctx: CompensationContext) => Promise<void>;
}

export type CompensationResult = { kind: 'done' } | { kind: 'park'; wakeAt: number } | { kind: 'failed'; error: SerializedError } | { kind: 'aborted' };

export interface ActivationInit {
  instance: WorkflowInstanceModel;
  definition: RegisteredWorkflow;
  journal: Journal;
  store: InstanceStore;
  epoch: number;
  /** The engine's copy of the section: an activation may outlive the container, whose `@Config` then throws. */
  config: WorkflowConfig;
  signal: AbortSignal;
  /** CreatedAt + the workflow's `timeout`; null without one. */
  deadline?: number | null;
  /** A fenced write matched no row: another replica owns the instance now. */
  onLeaseLost: () => void;
  /** A crash reached the activation: as far as the instance is concerned, this replica is dead. */
  onCrash: (err: unknown) => void;
  /** A journal row failed to commit for a reason other than a lost lease or a crash: nothing of this activation may commit after it. */
  onJournalFailed: (err: unknown, what?: string, fields?: Record<string, unknown>) => void;
  /** 'collect': only operations with a recorded outcome replay, registering their compensations; nothing else runs (D6). */
  mode?: 'run' | 'collect';
  /** The outbox covers the workflow connection (WorkflowEngine.resolve). */
  outboxReady?: boolean;
}

export interface Op {
  kind: StepKind;
  name: string;
  key: string;
  seq: number;
  /** Its number among the calls of its branch. A compensation takes no key from the lineage and has none. */
  call?: number;
  /** Results delivered to run() before this call. */
  after: number;
  /** Set once the operation's result is journaled. */
  order?: number;
}

type StepFn<T> = (s: { signal: AbortSignal; attempt: number }) => Promise<T> | T;

interface Save {
  status: StepStatus;
  attempt: number;
  startedAt: number;
  result?: { value: unknown };
  error?: SerializedError | null;
  meta?: StepMeta | null;
  finished?: boolean;
  /** Written inside the step's own transaction: the listeners are told once it committed, not by `saveStep`. */
  inStepTransaction?: boolean;
}

const MAX_NAME = 128;
const PRIORITY: Record<Interruption['kind'], number> = { park: 0, fail: 1, timeout: 2, nondeterminism: 3 };
const stepScope = new AsyncLocalStorage<string>();
/** A collecting replay parks on whatever has no recorded outcome; the engine never writes this park. */
const COLLECT_PARK: Park = { status: 'running', wakeAt: null, waitingFor: null };

/** The uuid v5 namespace of `ctx.uuid()`; changing it changes every id a replay derives. */
export const WORKFLOW_NAMESPACE = '6f1c2a7e-3b9d-4e84-9a0c-2d4e8b7f1a63';

/** The resource is kept in its JSON form: the first run hands the authorizer what every replay reads back. */
function waitMeta(name: string, opts: WaitForEventOptions, startedAt: number): StepMeta {
  if (opts.permission !== undefined && (typeof opts.permission !== 'string' || opts.permission.length === 0)) throw new InvalidArgument(`waitForEvent('${name}') permission must be a non-empty string`);
  const resource = opts.resource === undefined ? undefined : tryStringify(opts.resource);
  if (opts.resource !== undefined && resource === undefined) throw new InvalidArgument(`waitForEvent('${name}') resource must be representable as JSON`);
  return {
    timeoutAt: opts.timeout === undefined ? null : startedAt + wholeDuration(opts.timeout, `waitForEvent('${name}') timeout`),
    ...(opts.permission !== undefined ? { permission: opts.permission } : {}),
    ...(resource !== undefined ? { resource: JSON.parse(resource) as Record<string, unknown> } : {}),
  };
}

/**
 * @internal
 * Parallel operations parked at once: the instance wakes at the earliest wake time or on a signal for any of its
 * waits (`'*'` when they wait for different names), and replays the others.
 */
export function mergePark(a: Park, b: Park): Park {
  const wakes = [a.wakeAt, b.wakeAt].filter((w): w is number => w !== null);
  const names = [a.waitingFor, b.waitingFor].filter((n): n is string => n !== null);
  const waitingFor = names.length === 0 ? null : names.every((n) => n === names[0]) ? names[0] : '*';
  const earlier = (a.wakeAt ?? Infinity) <= (b.wakeAt ?? Infinity) ? a : b;
  return { status: waitingFor === null ? earlier.status : 'waiting', wakeAt: wakes.length === 0 ? null : Math.min(...wakes), waitingFor };
}

/**
 * What `run()` sees during one activation. Each durable operation takes the next journal key
 * `${kind}:${name}#${occurrence}` (D3): a recorded key returns its recorded outcome, an unrecorded one
 * executes and journals fenced by the claim epoch, and a blocking one that cannot finish parks the instance.
 */
@NewInstance()
@Injectable()
export class ActivationContext extends SyncService implements WorkflowContext {
  @Logger('WORKFLOW')
  protected Log: Log;

  @Autoinject(DbClock)
  protected Clock: DbClock;

  @Autoinject(Clock)
  protected Timers: Clock;

  @Autoinject(FaultInjector)
  protected Faults: FaultInjector;

  @Autoinject(WorkflowLifecycle)
  protected Lifecycle: WorkflowLifecycle;

  /** Lazy: a workflow that never calls `emit()` needs no queue. */
  @LazyInject(QueueService)
  protected Queue: Promise<QueueService>;

  @LazyInject(SignalAuthorizer)
  protected Authorizer: SignalAuthorizer | Promise<SignalAuthorizer>;

  public readonly instanceId: string;
  public readonly workflow: string;
  public readonly version: number;
  public readonly input: unknown;
  public readonly signal: AbortSignal;
  public log: Log;
  /** Read by the engine whatever `run()` did with the error that came with it. */
  public interruption: Interruption | null = null;
  public crashed = false;
  /** What crashed the activation; unset when another activation's crash took this one down. */
  public crashError: unknown;
  protected journalFailed = false;
  /** Registered by the succeeded steps this activation ran or replayed. */
  public readonly compensations: RegisteredCompensation[] = [];
  /** Live steps with a `compensate` whose body has not settled. */
  protected liveCompensable = 0;
  /** Set before the compensation pass: a step that commits later would never be undone, so it is refused. */
  protected sealed = false;

  protected seq = 0;
  protected readonly lineage = new Lineage();
  protected inflight = new Set<Promise<unknown>>();
  /** Blocking operations that cannot finish in this activation; their promises stay pending until the park or the end. */
  protected parked: ((err: unknown) => void)[] = [];
  protected pendingPark: Park | null = null;
  protected parkCheck = false;
  /** `run()` settled or the activation is draining: its outcome stands, nothing parks, journals or interrupts any more. */
  protected closed = false;
  protected parkDecided!: () => void;
  /** Resolves once the activation parks. */
  public readonly suspended = new Promise<void>((resolve) => {
    this.parkDecided = resolve;
  });
  protected gate: ReplayGate;
  /** Journal writes of non-transactional operations, in call order: a marker never commits after a later step. */
  protected writes: Promise<unknown> = Promise.resolve();

  constructor(protected readonly init: ActivationInit) {
    super();
    const i = init.instance;
    this.instanceId = i.Id;
    this.workflow = i.Workflow;
    this.version = i.Version;
    this.input = i.Input ?? null;
    this.signal = init.signal;
    init.signal.addEventListener(
      'abort',
      () => {
        // a crash elsewhere on this replica (the heartbeat, another activation): no later write may commit
        if (init.signal.reason === 'crashed') this.crashed = true;
        this.gate.abort(new WorkflowAborted(this.abortReason()));
      },
      { once: true },
    );
  }

  public resolve(): void {
    this.gate = new ReplayGate(this.init.journal.rows(), (error) => this.interrupt({ kind: 'nondeterminism', error }), { timers: this.Timers, ms: this.init.config.leaseTtl });
    this.log = this.Log.child('WORKFLOW', { instanceId: this.instanceId, workflow: this.workflow, version: this.version });
    super.resolve();
  }

  public get epoch(): number {
    return this.init.epoch;
  }

  public get mode(): 'run' | 'collect' {
    return this.init.mode ?? 'run';
  }

  public get deadline(): number | null {
    return this.init.deadline ?? null;
  }

  /** The instance passed its `timeout`: every later operation throws and the engine fails it. */
  public expire(): WorkflowTimeout {
    const error = new WorkflowTimeout(this.workflow, this.init.definition.timeoutMs ?? 0);
    this.interrupt({ kind: 'timeout', error });
    return error;
  }

  /** Async so an invalid policy rejects; the key is still taken synchronously at the call, so parallel calls keep their order. */
  public async step<T>(name: string, fn: StepFn<T>, opts: WorkflowStepOptions<T> = {}): Promise<T> {
    // before any body runs: an invalid policy would otherwise surface only when the step first fails
    const retry = this.retryPolicy(opts.retry);
    return this.begin('step', name, (op) => this.runStep(op, fn, opts, retry));
  }

  public sleep(duration: string | number, name = 'sleep'): Promise<void> {
    return this.begin('sleep', name, (op) => this.runSleep(op, () => this.Clock.now() + wholeDuration(duration, `sleep('${name}')`)));
  }

  public sleepUntil(at: number | Date, name = 'sleep'): Promise<void> {
    return this.begin('sleep', name, (op) =>
      this.runSleep(op, () => {
        const ms = Math.ceil(at instanceof Date ? at.getTime() : at);
        if (!Number.isSafeInteger(ms)) throw new InvalidArgument(`sleepUntil('${name}') needs a valid instant`);
        return ms;
      }),
    );
  }

  public waitForEvent<T = unknown>(name: string, opts: WaitForEventOptions = {}): Promise<WorkflowEvent<T> | undefined> {
    const problem = eventNameProblem(name);
    if (problem) return Promise.reject(new InvalidArgument(`waitForEvent name ${problem}`));
    return this.begin('wait', name, (op) => this.runWait<T>(op, opts));
  }

  /**
   * A transactional step whose body hands the message to the queue. With the outbox on this connection, the outbox
   * row and the journal row commit together: a replay never emits again, and every delivery carries the same MessageId.
   */
  public emit(name: string, message: QueueEvent | QueueJob): Promise<void> {
    return this.begin('emit', name, (op) => {
      // a copy: one message object handed to two parallel emits would otherwise be published once, under the last id
      const outgoing: QueueEvent | QueueJob = Object.assign(Object.create(Object.getPrototypeOf(message) as object), message, {
        MessageId: uuidv5(`${this.instanceId}:${op.key}`, WORKFLOW_NAMESPACE),
        Headers: message.Headers === undefined ? undefined : { ...message.Headers },
      });
      return this.runStep<void>(
        op,
        async () => {
          if (!this.init.outboxReady) throw new WorkflowOutboxNotConfigured();
          await (await this.Queue).emit(outgoing);
        },
        { transactional: true, persistResult: false },
        this.retryPolicy(undefined),
      );
    });
  }

  public branch<T>(name: string, fn: () => Promise<T> | T): Promise<T> {
    const problem = identifierProblem(name, MAX_NAME);
    if (problem) return Promise.reject(new InvalidArgument(`branch name ${problem}, got ${JSON.stringify(name.slice(0, 40))}`));
    // async, so a synchronous throw of fn rejects like any other failure of the branch
    return this.lineage.fork(name, async (): Promise<T> => fn());
  }

  public all<T, R>(items: readonly T[], fn: (item: T, index: number) => Promise<R> | R, opts: WorkflowAllOptions = {}): Promise<R[]> {
    const { concurrency } = opts;
    if (concurrency !== undefined && (!Number.isInteger(concurrency) || concurrency < 1)) return Promise.reject(new InvalidArgument(`ctx.all concurrency must be an integer >= 1, got ${String(concurrency)}`));
    // Named now, in the caller's turn: a branch started later runs where another branch has just finished.
    const branches = items.map((_, index) => this.lineage.open(`all:${index}`));
    const results = new Array<R>(items.length);
    let started = 0;
    let failed = false;
    const worker = async (): Promise<void> => {
      while (!failed && started < items.length) {
        const index = started++;
        try {
          await this.lineage.within(branches[index], async (): Promise<void> => {
            results[index] = await fn(items[index], index);
          });
        } catch (err) {
          failed = true;
          throw err;
        }
      }
    };
    return Promise.all(Array.from({ length: Math.min(concurrency ?? items.length, items.length) }, worker)).then(() => results);
  }

  public now(): number {
    const op = this.marker('now');
    if (this.init.journal.get(op.key)?.Status === 'succeeded') return this.init.journal.value(op.key) as number;
    const value = this.Clock.now();
    this.recordMarker(op, value);
    return value;
  }

  /** Derived, not random: a run that repeats before its marker commits produces the same id. */
  public uuid(): string {
    const op = this.marker('uuid');
    const value = uuidv5(`${this.instanceId}:${op.key}`, WORKFLOW_NAMESPACE);
    if (!this.init.journal.get(op.key)) this.recordMarker(op, value);
    return value;
  }

  public random(): number {
    const op = this.marker('random');
    const value = unitHash(`${this.instanceId}:${op.key}`);
    if (!this.init.journal.get(op.key)) this.recordMarker(op, value);
    return value;
  }

  public fail(reason: string, details?: unknown): never {
    const error = new WorkflowFailure(reason, details);
    this.interrupt({ kind: 'fail', error });
    throw error;
  }

  /** The engine hands over `run()`: once it settled, its outcome stands; no park (lazy or retry) overrides it. */
  public observe(run: Promise<unknown>): void {
    const settled = (): void => {
      this.closed = true;
    };
    void run.then(settled, settled);
  }

  /** Runs `run()` in this activation's root branch. */
  public enter<T>(fn: () => T): T {
    return this.lineage.run(fn);
  }

  /** Waits for every operation still in flight, e.g. the sibling of a suspended `Promise.all`; parked ones are abandoned. */
  public async drain(): Promise<void> {
    this.closed = true;
    while (this.inflight.size > 0) {
      // an operation may reach park() only now; park() rejects it at once once the activation is closed
      this.abandonParked();
      await Promise.allSettled([...this.inflight]);
    }
    await this.writes;
  }

  /** `next()` runs synchronously at the call, so parallel operations take their keys in call order. */
  protected async begin<T>(kind: StepKind, name: string, run: (op: Op) => Promise<T>): Promise<T> {
    const op = this.next(kind, name);
    // a branch stops at its first operation without an outcome, the others go on replaying; the park ends the replay
    return this.track(this.collecting(op) ? this.park(COLLECT_PARK) : run(op));
  }

  /** Markers return synchronously, so one without a recorded value ends its branch instead of parking it. */
  protected marker(name: 'now' | 'uuid' | 'random'): Op {
    const op = this.next('marker', name);
    if (this.collecting(op)) throw new WorkflowSuspended() as unknown;
    return op;
  }

  /** Ends a collecting replay; the engine refuses the pass if a compensable step has not registered by then. */
  public endCollect(): void {
    this.interrupt({ kind: 'park', park: COLLECT_PARK });
  }

  public seal(): void {
    this.sealed = true;
  }

  public mayCompensate(): boolean {
    return this.compensations.length > 0 || this.liveCompensable > 0 || this.init.journal.compensable().length > 0;
  }

  /** Journaled steps with a `compensate` that this activation has not registered: the pass may never undo a subset. */
  public missingCompensations(): string[] {
    const registered = new Set(this.compensations.map((c) => c.key));
    return this.init.journal.compensable().filter((key) => !registered.has(key));
  }

  protected collecting(op: Op): boolean {
    if (this.init.mode !== 'collect') return false;
    const status = this.init.journal.get(op.key)?.Status;
    return status !== 'succeeded' && status !== 'failed';
  }

  protected next(kind: StepKind, name: string): Op {
    const outer = stepScope.getStore();
    if (outer !== undefined) throw new WorkflowNestingError(`'${name}' (${kind}) was called inside step '${outer}'; durable operations cannot nest`);
    const problem = identifierProblem(name, MAX_NAME);
    if (problem) throw new InvalidArgument(`${kind} name ${problem}, got ${JSON.stringify(name.slice(0, 40))}`);
    this.assertLive();
    const { key, call } = this.lineage.take(`${kind}:${name}`, kind !== 'marker');
    const op: Op = { kind, name, key, seq: ++this.seq, call, after: this.gate.delivered };
    try {
      this.init.journal.check(op.key, call);
    } catch (err) {
      this.interrupt({ kind: 'nondeterminism', error: err as NonDeterminismError });
      throw err;
    }
    this.gate.call(op.key);
    return op;
  }

  protected assertLive(): void {
    if (this.crashed) throw new WorkflowAborted('crashed');
    if (this.journalFailed) throw new WorkflowAborted('journal-failed');
    // a race's loser that catches its abandonment cannot journal more work into a run that has ended
    if (this.closed) throw new WorkflowSuspended() as unknown;
    const i = this.interruption;
    // typed unknown: WorkflowSuspended is deliberately not an Error (see its class)
    if (i?.kind === 'park') throw new WorkflowSuspended() as unknown;
    if (i) throw i.error;
    if (this.signal.aborted) throw new WorkflowAborted(this.abortReason());
    if (this.deadline !== null && this.Clock.now() >= this.deadline) throw this.expire();
  }

  protected interrupt(requested: Interruption): void {
    if (this.closed) return;
    const next: Interruption = requested.kind === 'park' && this.pendingPark ? { kind: 'park', park: mergePark(this.pendingPark, requested.park) } : requested;
    const cur = this.interruption;
    if (!cur) this.interruption = next;
    else if (cur.kind === 'park' && next.kind === 'park') this.interruption = { kind: 'park', park: mergePark(cur.park, next.park) };
    else if (PRIORITY[next.kind] > PRIORITY[cur.kind]) this.interruption = next;
    const now = this.interruption;
    if (now) this.gate.abort(now.kind === 'park' ? new WorkflowSuspended() : now.error);
    if (now?.kind === 'park') this.parkDecided();
    this.abandonParked();
  }

  protected track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p);
    const untrack = (): void => {
      this.inflight.delete(p);
      if (this.parked.length > 0) this.checkPark();
    };
    void p.then(untrack, untrack);
    return p;
  }

  /** Records the park and leaves the operation pending: a sibling may still finish `run()` or need more work first. */
  protected async park(p: Park): Promise<never> {
    if (this.closed || this.interruption) throw new WorkflowSuspended() as unknown;
    this.pendingPark = this.pendingPark ? mergePark(this.pendingPark, p) : p;
    return new Promise<never>((_resolve, reject) => {
      this.parked.push(reject);
      this.checkPark();
    });
  }

  /**
   * Parks once `run()` has not settled and every operation in flight is parked, after the write queue drained and a
   * macrotask passed without a new durable call. A park never changes a result: whatever it cuts off (a non-durable
   * await, a branch that had not reached its next call) replays in the next activation, which can be as late as the
   * park's wake-up.
   */
  protected checkPark(): void {
    if (this.parkCheck) return;
    this.parkCheck = true;
    void this.parkWhenIdle();
  }

  protected async parkWhenIdle(): Promise<void> {
    const seq = this.seq;
    await this.writes;
    await new Promise<void>((resolve) => nextMacrotask(resolve));
    this.parkCheck = false;
    if (this.closed || this.interruption || this.parked.length === 0) return;
    // a collecting replay goes on until every compensable step registered, or the engine's cap ends it
    if (this.init.mode === 'collect' && this.missingCompensations().length > 0) return;
    if (this.seq !== seq) this.checkPark();
    else if (this.inflight.size === this.parked.length && this.pendingPark) this.interrupt({ kind: 'park', park: this.pendingPark });
  }

  protected abandonParked(): void {
    for (const reject of this.parked.splice(0)) reject(new WorkflowSuspended());
  }

  protected enqueueWrite<T>(work: () => Promise<T>): Promise<T> {
    const p = this.writes.then(work);
    this.writes = p.catch(() => undefined);
    return p;
  }

  protected abortReason(): AbortReason {
    if (this.crashed) return 'crashed';
    if (this.journalFailed) return 'journal-failed';
    return (this.signal.reason as AbortReason | undefined) ?? 'lease-lost';
  }

  /** Also called by the engine for a crash from `run()` itself or from the heartbeat. */
  public crash(err: unknown): void {
    if (this.crashed) return;
    this.crashed = true;
    this.crashError = err;
    this.gate.abort(new WorkflowAborted('crashed'));
    this.init.onCrash(err);
  }

  /** A journal write that failed leaves a hole a replay would fill differently (D3): no later write of this activation may commit. */
  protected abandonJournal(err: unknown, what?: string, fields?: Record<string, unknown>): void {
    if (this.journalFailed) return;
    this.journalFailed = true;
    this.gate.abort(new WorkflowAborted('journal-failed'));
    this.init.onJournalFailed(err, what, fields);
  }

  /**
   * Amendment 20: a journal row that failed for any reason but a crash or a lost lease abandons the activation.
   *
   * @param what - a log template, constant text; its values go into `fields`
   */
  protected journalWriteFailed(err: unknown, what?: string, fields?: Record<string, unknown>): unknown {
    if (isCrash(err)) this.crash(err);
    if (isCrash(err) || err instanceof WorkflowAborted) return err;
    this.abandonJournal(err, what, fields);
    return new WorkflowAborted('journal-failed');
  }

  protected async fault(name: FaultPointName, key: string): Promise<void> {
    try {
      await this.Faults.point(name, { instanceId: this.instanceId, key });
    } catch (err) {
      if (isCrash(err)) this.crash(err);
      throw err;
    }
  }

  protected async runStep<T>(op: Op, fn: StepFn<T>, opts: WorkflowStepOptions<T>, retry: NormalizedRetry): Promise<T> {
    const { journal } = this.init;
    const rec = journal.get(op.key);
    if (rec?.Status === 'succeeded' || rec?.Status === 'failed') {
      // before the gate releases it: the step ran even if this activation ends before run() sees its result
      if (rec.Status === 'succeeded') this.registerCompensation(op, journal.value(op.key) as T, opts, retry);
      await this.released(op);
      if (rec.Status === 'succeeded') return journal.value(op.key) as T;
      throw new WorkflowStepFailed(op.name, rec.Error ?? { name: 'Error', message: 'step failed' });
    }
    const wakeAt = rec?.Status === 'retrying' ? rec.Meta?.wakeAt : undefined;
    // a parallel step woke the instance early and this one waits out its own backoff
    if (wakeAt !== undefined && this.Clock.now() < wakeAt) return this.park({ status: 'running', wakeAt, waitingFor: null });
    return this.runLive(op, fn, opts, rec, retry);
  }

  /** The gate fails its waiters only when the activation has ended; they get what ended it. */
  protected async released(op: Op): Promise<void> {
    try {
      await this.gate.wait(op.key);
    } catch (err) {
      this.assertLive();
      throw err;
    }
  }

  protected async runLive<T>(op: Op, fn: StepFn<T>, opts: WorkflowStepOptions<T>, rec: StepRow | undefined, retry: NormalizedRetry): Promise<T> {
    const attempt = (rec?.Attempt ?? 0) + 1;
    const startedAt = this.Clock.now();
    let value: T;
    if (opts.compensate) this.liveCompensable++;
    try {
      value = await withSpan(`${op.kind} ${op.name}`, { attributes: { [SpinaAttr.WorkflowStep]: op.name, [SpinaAttr.WorkflowStepAttempt]: attempt } }, () => this.execute(op, fn, attempt, startedAt, opts), markSpanErrorType);
    } catch (err) {
      throw await this.stepFailed(op, err, attempt, startedAt, retry);
    } finally {
      if (opts.compensate) this.liveCompensable--;
    }
    this.registerCompensation(op, value, opts, retry);
    await this.fault('workflow.after-journal', op.key);
    await this.gate.live(op.order);
    return value;
  }

  protected async execute<T>(op: Op, fn: StepFn<T>, attempt: number, startedAt: number, opts: WorkflowStepOptions<T>): Promise<T> {
    const call = (): Promise<T> => stepScope.run(op.name, () => Promise.resolve().then(() => fn({ signal: this.signal, attempt })));
    const journalIt = async (value: T, inStepTransaction = false): Promise<T> => {
      const kept = opts.persistResult === false ? undefined : this.checkResult(op, value);
      await this.saveStep(op, { status: 'succeeded', attempt, startedAt, result: kept === undefined ? undefined : { value: kept }, meta: opts.compensate ? { compensate: true } : null, finished: true, inStepTransaction }).catch((err: unknown) => {
        throw this.journalWriteFailed(err);
      });
      return opts.persistResult === false ? value : (kept as T);
    };
    if (opts.transactional) {
      // earlier markers first; the journal write inside the transaction bypasses the queue, which could wait on it
      await this.writes;
      const before = this.init.journal.get(op.key);
      let journaled = false;
      let kept: T;
      try {
        kept = await scopedWorkflowDriver().transaction(async () => {
          const value = await call();
          await this.fault('workflow.after-step-fn', op.key);
          const journaledValue = await journalIt(value, true);
          journaled = true;
          return journaledValue;
        });
      } catch (err) {
        if (!journaled) throw err;
        // the body succeeded and its row was written, then COMMIT failed: a journal failure, not the step's
        this.init.journal.restore(op.key, before);
        throw this.journalWriteFailed(err);
      }
      await this.tellFinished(op, { status: 'succeeded', attempt, startedAt });
      return kept;
    }
    const value = await call();
    await this.fault('workflow.after-step-fn', op.key);
    return this.enqueueWrite(() => journalIt(value));
  }

  /** The value a replay will see: its JSON form, within `maxStepResultBytes`. */
  protected checkResult(op: Op, value: unknown): unknown {
    if (value === undefined) return undefined;
    const limit = this.init.config.maxStepResultBytes;
    const json = tryStringify(value);
    if (json === undefined) throw new WorkflowStepResultTooLarge(op.name, null, limit);
    const bytes = Buffer.byteLength(json);
    if (bytes > limit) throw new WorkflowStepResultTooLarge(op.name, bytes, limit);
    return JSON.parse(json) as unknown;
  }

  /** Returns what the step throws to `run()`: a retry parks the instance, a final failure is journaled. */
  protected async stepFailed(op: Op, err: unknown, attempt: number, startedAt: number, retry: NormalizedRetry): Promise<unknown> {
    if (this.crashed || isCrash(err)) {
      this.crash(err);
      return err;
    }
    if (err instanceof LeaseLostError || err instanceof WorkflowAborted || this.signal.aborted) return new WorkflowAborted(this.abortReason());
    const error = serializeError(err, op.name);
    const again = isRetryable(retry, err) && attempt < retry.attempts;
    // the row carries its own wake time: a replay before it parks again instead of running the attempt early
    const wakeAt = again ? this.retryAt(op, retry, attempt) : null;
    try {
      await this.enqueueWrite(() => this.saveStep(op, { status: again ? 'retrying' : 'failed', attempt, startedAt, error, meta: wakeAt === null ? null : { wakeAt }, finished: true }));
    } catch (writeErr) {
      return this.journalWriteFailed(writeErr);
    }
    if (wakeAt === null) {
      await this.gate.live(op.order);
      return new WorkflowStepFailed(op.name, error, err);
    }
    return this.park({ status: 'running', wakeAt, waitingFor: null });
  }

  protected retryAt(op: Op, retry: NormalizedRetry, attempt: number): number {
    return this.Clock.now() + computeBackoff(retry, attempt, () => unitHash(`${this.instanceId}:${op.key}:${attempt}`));
  }

  /** The wake time is computed once, on the database clock; every replay reads it back from the row. */
  protected async runSleep(op: Op, target: () => number): Promise<void> {
    const { journal } = this.init;
    const rec = journal.get(op.key);
    if (rec?.Status === 'succeeded') return this.released(op);
    const wakeAt = rec?.Meta?.wakeAt ?? target();
    const startedAt = this.Clock.now();
    if (this.Clock.now() >= wakeAt) {
      await this.record(op, { status: 'succeeded', attempt: 1, startedAt, meta: { wakeAt }, finished: true });
      return this.gate.live(op.order);
    }
    if (!rec) {
      await this.record(op, { status: 'pending', attempt: 1, startedAt, meta: { wakeAt } });
      await this.fault('workflow.after-journal', op.key);
    }
    return this.park({ status: 'sleeping', wakeAt, waitingFor: null });
  }

  /**
   * Markers are synchronous: the row is queued, and every later journal write of this activation commits after it.
   * A failed write abandons the activation (D3): `run()` already holds a value a replay would compute anew.
   */
  protected recordMarker(op: Op, value: unknown): void {
    const startedAt = this.Clock.now();
    void this.track(
      this.enqueueWrite(() => this.saveStep(op, { status: 'succeeded', attempt: 1, startedAt, result: { value }, finished: true })).catch((err: unknown) => {
        this.journalWriteFailed(err);
      }),
    );
  }

  /** The first run records the timeout and permission; replays honour the recorded ones, whatever `opts` say now. */
  protected async runWait<T>(op: Op, opts: WaitForEventOptions): Promise<WorkflowEvent<T> | undefined> {
    const { journal } = this.init;
    const rec = journal.get(op.key);
    if (rec?.Status === 'succeeded') {
      await this.released(op);
      return (journal.value(op.key) ?? undefined) as WorkflowEvent<T> | undefined;
    }
    const startedAt = this.Clock.now();
    const meta = rec?.Meta ?? waitMeta(op.name, opts, startedAt);
    if (!rec) {
      await this.record(op, { status: 'pending', attempt: 1, startedAt, meta });
      await this.fault('workflow.after-journal', op.key);
    }
    const event = await this.consume<T>(op, meta, startedAt);
    const timeoutAt = meta.timeoutAt ?? null;
    if (event === undefined && timeoutAt !== null && this.Clock.now() >= timeoutAt) await this.record(op, { status: 'succeeded', attempt: 1, startedAt, finished: true });
    // a wait that loses a race stays pending and consumes events of its name on later replays
    else if (event === undefined) return this.park({ status: 'waiting', wakeAt: timeoutAt, waitingFor: op.name });
    await this.gate.live(op.order);
    return event;
  }

  /**
   * Oldest pending event first (insert order); the conditional consume under the fence lets only one activation take an event. A
   * permissioned wait asks the SignalAuthorizer at consumption time and rejects what it denies (D7).
   */
  protected async consume<T>(op: Op, meta: StepMeta, startedAt: number): Promise<WorkflowEvent<T> | undefined> {
    const pending = await WorkflowEventModel.where({ InstanceId: this.instanceId, Name: op.name, State: 'pending' }).onPrimary().orderBy('Id');
    for (const e of pending) {
      if (meta.permission !== undefined && !(await this.authorized(e, meta.permission, meta.resource))) {
        await this.rejectEvent(e.Id);
        continue;
      }
      const event: WorkflowEvent<T> = { name: e.Name, payload: e.Payload as T, receivedAt: e.ReceivedAt, ...(e.Principal ? { principal: e.Principal } : {}) };
      const take = async (): Promise<boolean> => (await WorkflowEventModel.update({ State: 'consumed', ConsumedByKey: op.key }).where({ Id: e.Id, State: 'pending' })).RowsAffected === 1;
      if (await this.record(op, { status: 'succeeded', attempt: 1, startedAt, result: { value: event }, finished: true }, take)) return event;
    }
    return undefined;
  }

  /** An authorizer that fails decides nothing: the event stays pending and a later activation asks again. Only `true` allows. */
  protected async authorized(e: WorkflowEventModel, permission: string, resource: Record<string, unknown> | undefined): Promise<boolean> {
    try {
      const authorizer = await this.Authorizer;
      return (await authorizer.authorize(e.Principal ?? undefined, permission, resource, { instanceId: this.instanceId, workflow: this.workflow, event: e.Name })) === true;
    } catch (err) {
      throw this.journalWriteFailed(err, "the signal authorizer failed for event '${signal}'", { signal: e.Name });
    }
  }

  /** Fenced and conditional on 'pending', like a consume. */
  protected rejectEvent(eventId: number): Promise<unknown> {
    const { store, epoch } = this.init;
    const reject = async (): Promise<unknown> => await WorkflowEventModel.update({ State: 'rejected' }).where({ Id: eventId, State: 'pending' });
    return this.enqueueWrite(() => this.guarded(() => store.fenced(this.instanceId, epoch, this.Clock.now(), reject))).catch((err: unknown) => {
      throw this.journalWriteFailed(err);
    });
  }

  /** The closure is rebuilt on every replay, so a compensation is registered by the replayed step, not stored. */
  protected registerCompensation<T>(op: Op, value: T, opts: WorkflowStepOptions<T>, retry: NormalizedRetry): void {
    const compensate = opts.compensate;
    if (!compensate) return;
    const row = this.init.journal.get(op.key);
    const order = op.order ?? row?.Meta?.order ?? 0;
    this.compensations.push({ key: op.key, id: row?.Id ?? 0, name: op.name, order, retry, run: (ctx) => compensate(value, ctx) });
    if (this.init.mode === 'collect' && this.missingCompensations().length === 0) this.endCollect();
  }

  /** Exactly the fields of `CompensationContext`: no `step`, `emit` or markers inside a compensation (D6). */
  protected compensationContext(signal: AbortSignal): CompensationContext {
    return { instanceId: this.instanceId, workflow: this.workflow, version: this.version, input: this.input, signal, log: this.log };
  }

  /**
   * Runs the registered compensations newest first, each journaled as `compensate:<step>#<occurrence>` and retried
   * under its step's policy. Called by the engine after `run()` settled, under the activation's lease.
   */
  public async compensate(signal: AbortSignal): Promise<CompensationResult> {
    signal.addEventListener(
      'abort',
      () => {
        if (signal.reason === 'crashed') this.crashed = true;
      },
      { once: true },
    );
    // rows without Meta.order (older journals) have order 0 and unwind by row Id, the insert order
    const pending = [...this.compensations].sort((a, b) => b.order - a.order || b.id - a.id);
    for (const [i, c] of pending.entries()) {
      const op: Op = { kind: 'compensate', name: c.name, key: `compensate:${c.key.slice(c.key.indexOf(':') + 1)}`, seq: COMPENSATION_SEQ_BASE + i, after: this.gate.delivered };
      const rec = this.init.journal.get(op.key);
      if (rec?.Status === 'succeeded') continue;
      if (rec?.Status === 'failed') return { kind: 'failed', error: rec.Error ?? { name: 'Error', message: 'compensation failed', step: c.name } };
      const wakeAt = rec?.Status === 'retrying' ? rec.Meta?.wakeAt : undefined;
      if (wakeAt !== undefined && this.Clock.now() < wakeAt) return { kind: 'park', wakeAt };
      const result = await this.runCompensation(op, c, (rec?.Attempt ?? 0) + 1, signal);
      if (result) return result;
    }
    return { kind: 'done' };
  }

  /** `null`: this compensation succeeded, go on with the next one. */
  protected async runCompensation(op: Op, c: RegisteredCompensation, attempt: number, signal: AbortSignal): Promise<CompensationResult | null> {
    if (signal.aborted || this.crashed) return { kind: 'aborted' };
    const startedAt = this.Clock.now();
    const failure = await this.invoke(op, c, signal);
    if (failure && (this.crashed || isCrash(failure.err))) {
      this.crash(failure.err);
      return { kind: 'aborted' };
    }
    if (failure && signal.aborted) return { kind: 'aborted' };
    try {
      return await this.journalCompensation(op, c, attempt, startedAt, failure);
    } catch (err) {
      // the compensation ran but its row is missing: the pass resumes at it on the next activation
      this.journalWriteFailed(err, "the journal row of '${key}' could not be written", { key: op.key });
      return { kind: 'aborted' };
    }
  }

  /**
   * The compensation's own signal also aborts after `workflow.compensationTimeout`, which is a retryable failure: the
   * pass goes on without waiting for a body that ignores it, so its effects are at least once.
   */
  protected async invoke(op: Op, c: RegisteredCompensation, signal: AbortSignal): Promise<{ err: unknown } | undefined> {
    const ac = new AbortController();
    const relay = (): void => ac.abort(signal.reason);
    signal.addEventListener('abort', relay, { once: true });
    const { config } = this.init;
    let clear = (): void => undefined;
    const expired = new Promise<{ err: unknown }>((resolve) => {
      const handle = this.Timers.setTimeout(() => {
        const err = new WorkflowCompensationTimeout(op.name, config.compensationTimeout);
        ac.abort(err);
        resolve({ err });
      }, config.compensationTimeout);
      clear = () => this.Timers.clearTimeout(handle);
    });
    const body = stepScope.run(op.name, () => Promise.resolve().then(() => c.run(this.compensationContext(ac.signal)))).then(
      () => undefined,
      (err: unknown) => ({ err }),
    );
    try {
      return await Promise.race([body, expired]);
    } finally {
      clear();
      signal.removeEventListener('abort', relay);
    }
  }

  protected async journalCompensation(op: Op, c: RegisteredCompensation, attempt: number, startedAt: number, failure: { err: unknown } | undefined): Promise<CompensationResult | null> {
    if (!failure) {
      await this.saveStep(op, { status: 'succeeded', attempt, startedAt, meta: null, finished: true });
      await this.fault('workflow.after-journal', op.key);
      return null;
    }
    const error = serializeError(failure.err, op.name);
    const again = isRetryable(c.retry, failure.err) && attempt < c.retry.attempts;
    const wakeAt = again ? this.retryAt(op, c.retry, attempt) : null;
    await this.saveStep(op, { status: again ? 'retrying' : 'failed', attempt, startedAt, error, meta: wakeAt === null ? null : { wakeAt }, finished: true });
    return wakeAt === null ? { kind: 'failed', error } : { kind: 'park', wakeAt };
  }

  /** A blocking operation's journal row, queued behind earlier writes; a failed write is not the operation's failure. */
  protected record(op: Op, s: Save, claim?: () => Promise<boolean>): Promise<StepRow | null> {
    return this.enqueueWrite(() => this.saveStep(op, s, claim)).catch((err: unknown) => {
      throw this.journalWriteFailed(err);
    });
  }

  protected retryPolicy(own: RetryPolicyOptions | undefined): NormalizedRetry {
    const where = `workflow '${this.workflow}'`;
    const retry = normalizeRetry(own ?? this.init.definition.options.retry ?? this.init.config.retry, where);
    return { ...retry, delayMs: wholeDuration(retry.delayMs, `${where} retry.delay`), maxDelayMs: wholeDuration(retry.maxDelayMs, `${where} retry.maxDelay`) };
  }

  protected stepWrite(op: Op, s: Save, now: number): StepWrite {
    return {
      instanceId: this.instanceId,
      seq: op.seq,
      key: op.key,
      kind: op.kind,
      status: s.status,
      attempt: s.attempt,
      result: s.result,
      error: s.error,
      meta: s.meta,
      startedAt: s.startedAt,
      finishedAt: s.finished ? now : null,
    };
  }

  /** Runs a fenced write; a lost claim aborts the activation and surfaces as `WorkflowAborted('lease-lost')`. */
  protected async guarded<T>(work: () => Promise<T>): Promise<T> {
    if (this.crashed) throw new WorkflowAborted('crashed');
    if (this.journalFailed) throw new WorkflowAborted('journal-failed');
    try {
      return await work();
    } catch (err) {
      if (!(err instanceof LeaseLostError)) throw err;
      this.init.onLeaseLost();
      throw new WorkflowAborted('lease-lost');
    }
  }

  /** `claim` runs under the fence before the row: when it returns false nothing is journaled and null comes back. */
  protected async saveStep(op: Op, s: Save, claim?: () => Promise<boolean>): Promise<StepRow | null> {
    if (this.crashed) throw new WorkflowAborted('crashed');
    if (this.journalFailed) throw new WorkflowAborted('journal-failed');
    if (this.sealed && op.kind !== 'compensate') throw new WorkflowAborted(this.abortReason());
    await this.fault('workflow.before-journal', op.key);
    const { store, journal, epoch } = this.init;
    if (!Number.isInteger(op.after)) throw new InvalidOperation(`'${op.key}' has no Meta.after: the replay gate could not place its result`);
    const final = s.status === 'succeeded' || s.status === 'failed';
    const kept = s.meta === undefined ? journal.get(op.key)?.Meta : s.meta;
    const row = await this.guarded(() => {
      const now = this.Clock.now();
      return store.fenced(this.instanceId, epoch, now, async () => {
        if (claim && !(await claim())) return null;
        // Taken under the row lock the fence UPDATE holds until commit, so the order is the commit order.
        const meta: StepMeta = { ...kept, after: op.after, ...(op.call === undefined ? {} : { call: op.call }), ...(final ? { order: journal.nextOrder() } : {}) };
        op.order = meta.order;
        return store.saveStep(journal.get(op.key), this.stepWrite(op, { ...s, meta }, now));
      });
    });
    if (row) journal.record(row);
    if (row && !s.inStepTransaction) await this.tellFinished(op, s);
    return row;
  }

  /** A journal row committed; a final one is told as `step.finished`, or `step.compensated` for a compensation. Retries and pending rows are not. */
  protected async tellFinished(op: Op, s: Pick<Save, 'status' | 'attempt' | 'startedAt' | 'error'>): Promise<void> {
    if (s.status !== 'succeeded' && s.status !== 'failed') return;
    const instance = instanceSnapshot(this.init.instance);
    const event: WorkflowLifecycleEvent =
      op.kind === 'compensate'
        ? { type: 'step.compensated', instance, step: op.name, status: s.status }
        : {
            type: 'step.finished',
            instance,
            step: op.name,
            kind: op.kind,
            status: s.status,
            attempt: s.attempt,
            durationMs: this.Clock.now() - s.startedAt,
            error: s.error ? Object.freeze({ ...s.error }) : null,
          };
    await this.Lifecycle.tell(event);
  }
}
