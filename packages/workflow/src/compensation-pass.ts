import { Autoinject, Injectable, NewInstance } from '@spinajs/di';
import { Clock, DbClock, isRetryable, type NormalizedRetry } from '@spinajs/durable';
import { isCrash } from '@spinajs/exceptions';
import type { Log } from '@spinajs/log-common';
import type { CompensationContext, SerializedError } from './contract.js';
import { serializeError, WorkflowCompensationTimeout } from './errors.js';
import type { ReplayGate } from './gate.js';
import type { JournalWriter, Op } from './journal-writer.js';
import { COMPENSATION_SEQ_BASE, type Journal } from './journal.js';
import type { WorkflowInstanceModel } from './models/WorkflowInstanceModel.js';
import { retryDelay } from './policy.js';
import { stepScope } from './step-scope.js';
import type { WorkflowConfig } from './workflow-config.js';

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

export interface CompensationPassInit {
  instance: WorkflowInstanceModel;
  journal: Journal;
  config: WorkflowConfig;
}

/** The compensations of one activation: what its steps registered, whether that is all of them, and the pass that runs them. */
@NewInstance()
@Injectable()
export class CompensationPass {
  @Autoinject(DbClock)
  protected Clock: DbClock;

  @Autoinject(Clock)
  protected Timers: Clock;

  /** Registered by the succeeded steps this activation ran or replayed. */
  public readonly registered: RegisteredCompensation[] = [];

  constructor(
    protected readonly init: CompensationPassInit,
    protected readonly writer: JournalWriter,
    protected readonly gate: ReplayGate,
    protected readonly log: Log,
  ) {}

  /** Journaled steps with a `compensate` that this activation has not registered: the pass may never undo a subset. */
  public missing(): string[] {
    const registered = new Set(this.registered.map((c) => c.key));
    return this.init.journal.compensable().filter((key) => !registered.has(key));
  }

  /** Exactly the fields of `CompensationContext`: no `step`, `emit` or markers inside a compensation (D6). */
  protected compensationContext(signal: AbortSignal): CompensationContext {
    const { Id, Workflow, Version, Input } = this.init.instance;
    return { instanceId: Id, workflow: Workflow, version: Version, input: Input ?? null, signal, log: this.log };
  }

  /**
   * Runs the registered compensations newest first, each journaled as `compensate:<step>#<occurrence>` and retried
   * under its step's policy. Called by the runner after `run()` settled, under the activation's lease.
   */
  public async run(signal: AbortSignal): Promise<CompensationResult> {
    this.writer.stopOnCrash(signal);
    // rows without Meta.order (older journals) have order 0 and unwind by row Id, the insert order
    const pending = [...this.registered].sort((a, b) => b.order - a.order || b.id - a.id);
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
    if (signal.aborted || this.writer.crashed) return { kind: 'aborted' };
    const startedAt = this.Clock.now();
    const failure = await this.invoke(op, c, signal);
    if (failure && (this.writer.crashed || isCrash(failure.err))) {
      this.writer.crash(failure.err);
      return { kind: 'aborted' };
    }
    if (failure && signal.aborted) return { kind: 'aborted' };
    try {
      return await this.journalCompensation(op, c, attempt, startedAt, failure);
    } catch (err) {
      // the compensation ran but its row is missing: the pass resumes at it on the next activation
      this.writer.journalWriteFailed(err, "the journal row of '${key}' could not be written", { key: op.key });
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
      await this.writer.saveStep(op, { status: 'succeeded', attempt, startedAt, meta: null, finished: true });
      await this.writer.fault('workflow.after-journal', op.key);
      return null;
    }
    const error = serializeError(failure.err, op.name);
    const again = isRetryable(c.retry, failure.err) && attempt < c.retry.attempts;
    const wakeAt = again ? this.Clock.now() + retryDelay(c.retry, attempt, this.init.instance.Id, op.key) : null;
    await this.writer.saveStep(op, { status: again ? 'retrying' : 'failed', attempt, startedAt, error, meta: wakeAt === null ? null : { wakeAt }, finished: true });
    return wakeAt === null ? { kind: 'failed', error } : { kind: 'park', wakeAt };
  }
}
