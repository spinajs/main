import { Autoinject, Injectable, NewInstance } from '@spinajs/di';
import { DbClock, FaultInjector, type FaultPointName } from '@spinajs/durable';
import { InvalidOperation, isCrash } from '@spinajs/exceptions';
import type { SerializedError, StepKind, StepMeta, StepStatus } from './contract.js';
import { LeaseLostError, WorkflowAborted, type AbortReason } from './errors.js';
import type { ReplayGate } from './gate.js';
import type { Journal, StepRow } from './journal.js';
import { instanceSnapshot, WorkflowLifecycle, type WorkflowLifecycleEvent } from './lifecycle.js';
import type { WorkflowInstanceModel } from './models/WorkflowInstanceModel.js';
import type { InstanceStore, StepWrite } from './store.js';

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

export interface Save {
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

export interface JournalWriterInit {
  instance: WorkflowInstanceModel;
  journal: Journal;
  store: InstanceStore;
  epoch: number;
  signal: AbortSignal;
  /** A fenced write matched no row: another replica owns the instance now. */
  onLeaseLost: () => void;
  /** A crash reached the activation: as far as the instance is concerned, this replica is dead. */
  onCrash: (err: unknown) => void;
  /** A journal row failed to commit for a reason other than a lost lease or a crash: nothing of this activation may commit after it. */
  onJournalFailed: (err: unknown, what?: string, fields?: Record<string, unknown>) => void;
}

/**
 * Every journal write of one activation: in call order, under the fence of its claim, and none after a crash or a write
 * that failed. The gate and the owner of the activation are told when it ends the activation.
 */
@NewInstance()
@Injectable()
export class JournalWriter {
  @Autoinject(DbClock)
  protected Clock: DbClock;

  @Autoinject(FaultInjector)
  protected Faults: FaultInjector;

  @Autoinject(WorkflowLifecycle)
  protected Lifecycle: WorkflowLifecycle;

  public crashed = false;
  /** What crashed the activation; unset when another activation's crash took this one down. */
  public crashError: unknown;
  protected journalFailed = false;
  protected sealed = false;
  /** Journal writes of non-transactional operations, in call order: a marker never commits after a later step. */
  protected writes: Promise<unknown> = Promise.resolve();
  protected readonly instanceId: string;

  constructor(
    protected readonly init: JournalWriterInit,
    protected readonly gate: ReplayGate,
  ) {
    this.instanceId = init.instance.Id;
  }

  /** Settles once the writes queued so far have. */
  public get idle(): Promise<unknown> {
    return this.writes;
  }

  /** For a crash elsewhere on this replica (the heartbeat, another activation): no later write may commit. */
  public stopOnCrash(signal: AbortSignal): void {
    signal.addEventListener(
      'abort',
      () => {
        if (signal.reason === 'crashed') this.crashed = true;
      },
      { once: true },
    );
  }

  /** Called before the compensation pass: a step that commits later would never be undone, so it is refused. */
  public seal(): void {
    this.sealed = true;
  }

  public assertOpen(): void {
    if (this.crashed) throw new WorkflowAborted('crashed');
    if (this.journalFailed) throw new WorkflowAborted('journal-failed');
  }

  public abortReason(): AbortReason {
    if (this.crashed) return 'crashed';
    if (this.journalFailed) return 'journal-failed';
    return (this.init.signal.reason as AbortReason | undefined) ?? 'lease-lost';
  }

  public enqueueWrite<T>(work: () => Promise<T>): Promise<T> {
    const p = this.writes.then(work);
    this.writes = p.catch(() => undefined);
    return p;
  }

  /** Also called by the runner for a crash from `run()` itself or from the heartbeat. */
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
  public journalWriteFailed(err: unknown, what?: string, fields?: Record<string, unknown>): unknown {
    if (isCrash(err)) this.crash(err);
    if (isCrash(err) || err instanceof WorkflowAborted) return err;
    this.abandonJournal(err, what, fields);
    return new WorkflowAborted('journal-failed');
  }

  public async fault(name: FaultPointName, key: string): Promise<void> {
    try {
      await this.Faults.point(name, { instanceId: this.instanceId, key });
    } catch (err) {
      if (isCrash(err)) this.crash(err);
      throw err;
    }
  }

  /** A blocking operation's journal row, queued behind earlier writes; a failed write is not the operation's failure. */
  public record(op: Op, s: Save, claim?: () => Promise<boolean>): Promise<StepRow | null> {
    return this.enqueueWrite(() => this.saveStep(op, s, claim)).catch((err: unknown) => {
      throw this.journalWriteFailed(err);
    });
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

  /** A queued write under the fence that journals nothing. */
  public fenced(work: () => Promise<unknown>): Promise<unknown> {
    const { store, epoch } = this.init;
    return this.enqueueWrite(() => this.guarded(() => store.fenced(this.instanceId, epoch, this.Clock.now(), work))).catch((err: unknown) => {
      throw this.journalWriteFailed(err);
    });
  }

  /** Runs a fenced write; a lost claim aborts the activation and surfaces as `WorkflowAborted('lease-lost')`. */
  protected async guarded<T>(work: () => Promise<T>): Promise<T> {
    this.assertOpen();
    try {
      return await work();
    } catch (err) {
      if (!(err instanceof LeaseLostError)) throw err;
      this.init.onLeaseLost();
      throw new WorkflowAborted('lease-lost');
    }
  }

  /** `claim` runs under the fence before the row: when it returns false nothing is journaled and null comes back. */
  public async saveStep(op: Op, s: Save, claim?: () => Promise<boolean>): Promise<StepRow | null> {
    this.assertOpen();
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
  public async tellFinished(op: Op, s: Pick<Save, 'status' | 'attempt' | 'startedAt' | 'error'>): Promise<void> {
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
