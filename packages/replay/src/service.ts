import { Autoinject, Container, Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';

import { REPLAY_MAX_CHANGES_LIMIT, replayLimits, replayWindow } from './config.js';
import type { ReplayLimits } from './config.js';
import { RecordingSource, ReplayService, Replayer, StateSource } from './contracts.js';
import type { Recording, ReplayMissing, ReplayOutcome, ReplayReport, ReplayRunOptions, StateView } from './contracts.js';
import { RecordingUnreadable, ReplayBusy } from './errors.js';
import type { ReplayWindow } from './history.js';
import { ReplayBudgetExceeded } from './history-scan.js';
import { verdictOf } from './verdict.js';

interface DomainParts {
  readonly recordings: RecordingSource;
  readonly replayer: Replayer;
  readonly state: StateSource;
}

interface Watched {
  readonly view: StateView;
  failure?: { readonly error: unknown };
  reading: number;
  sealed: boolean;
}

/** `work` is the replayer's promise, once it was called. */
interface Run {
  work?: Promise<unknown>;
}

/**
 * Loads a recording from the `RecordingSource` of its domain, hands the domain's `Replayer` the state at the
 * recording's instant through the registered `StateSource`, and applies the verdict rules to what it answers.
 */
@Singleton()
@Injectable(ReplayService)
export class DomainReplayService extends ReplayService {
  @Autoinject(Container)
  protected Container!: IContainer;

  private readonly running = new Map<string, number>();

  /**
   * @throws ReplayBusy when `concurrency` replays of the domain run in this process already
   * @throws InvalidOperation when the domain has no `RecordingSource` or `Replayer`, or one of them twice; when no `StateSource` is registered; when `options.maxChanges` is not a positive integer
   * @throws InvalidConfiguration when the schema refused the `replay` section (`replayLimits`)
   * @throws InvalidOperation before a `Configuration` is resolved
   */
  async replay(domain: string, id: string, options: ReplayRunOptions = {}): Promise<ReplayReport | undefined> {
    options.signal?.throwIfAborted();
    // NaN would switch the budget off: no count is ever greater than it.
    if (options.maxChanges !== undefined && !(Number.isInteger(options.maxChanges) && options.maxChanges >= 1)) throw new InvalidOperation(`replay: maxChanges must be a positive integer, not ${options.maxChanges}`);
    const parts = await this.partsOf(domain);
    const limits = replayLimits(domain, this.Container);
    const running = this.running.get(domain) ?? 0;
    if (running >= limits.concurrency) throw new ReplayBusy(domain, limits.concurrency);
    this.running.set(domain, running + 1);
    const run: Run = {};
    try {
      return await this.evaluate(domain, id, parts, limits, options, run);
    } finally {
      // A replayer abandoned at the timeout or the caller's abort keeps its slot until it settles: concurrency bounds the work, not the calls.
      const release = (): void => void this.running.set(domain, (this.running.get(domain) ?? 1) - 1);
      void Promise.resolve(run.work).then(release, release);
    }
  }

  private async partsOf(domain: string): Promise<DomainParts> {
    // Typed as resolved, yet DI answers a promise when a registered part has a dependency that resolves asynchronously.
    const [recordings, replayers, state] = await Promise.all([this.Container.resolve(Array.ofType(RecordingSource)), this.Container.resolve(Array.ofType(Replayer)), this.Container.resolveOptional(StateSource)]);
    const own = { recordings: this.partOf(domain, recordings, 'RecordingSource'), replayer: this.partOf(domain, replayers, 'Replayer') };
    if (state === undefined) throw new InvalidOperation('replay: no StateSource is registered in this process');
    return { ...own, state };
  }

  private partOf<T extends { readonly domain: string }>(domain: string, registered: readonly T[], what: string): T {
    const found = registered.filter((p) => p.domain === domain);
    if (found.length === 1) return found[0];
    throw new InvalidOperation(found.length === 0 ? `replay: no ${what} is registered for the domain ${domain}` : `replay: ${what} is registered ${found.length} times for the domain ${domain}; keep one`);
  }

  private async evaluate(domain: string, id: string, parts: DomainParts, limits: ReplayLimits, options: ReplayRunOptions, run: Run): Promise<ReplayReport | undefined> {
    let recording: Recording | undefined;
    try {
      recording = await parts.recordings.load(id);
    } catch (e) {
      if (!(e instanceof RecordingUnreadable)) throw e;
      return this.reportOf(id, domain, undefined, this.refused(`the record is not readable: ${e.message}`));
    }
    if (recording === undefined) return undefined;
    if (recording.domain !== domain) return this.reportOf(id, domain, recording.outcome, this.refused(`the recording belongs to the domain ${recording.domain}`));
    const window = replayWindow(recording, limits);
    const unplaced = this.outsideCalendar(recording.at, window, limits.clockSkewMs);
    if (unplaced !== undefined) return this.reportOf(id, domain, recording.outcome, this.refused(unplaced));
    const timeout = AbortSignal.timeout(limits.timeoutMs);
    const ended = new AbortController();
    const signal = AbortSignal.any(options.signal === undefined ? [timeout, ended.signal] : [options.signal, timeout, ended.signal]);
    const budget = Object.freeze({ maxChanges: Math.min(options.maxChanges ?? limits.maxChanges, REPLAY_MAX_CHANGES_LIMIT), maxKeys: limits.maxKeys });
    let view: Watched | undefined;
    let outcome: ReplayOutcome;
    try {
      // The caller may have aborted while the recording loaded.
      signal.throwIfAborted();
      view = this.watched(parts.state.view(recording.at, window, budget, signal));
      const work = parts.replayer.replay(recording, view.view, signal, budget);
      run.work = work;
      const answer = await abandonedOnAbort(signal, work);
      // A replayer that went on after a read of the state failed answers without that state.
      if (view.failure !== undefined) throw view.failure.error;
      outcome = view.reading === 0 ? answer : { outcome: 'unknown', missing: [{ input: 'state', reason: `the replayer answered without waiting for ${view.reading} of its reads of the state` }], divergences: [] };
    } catch (e) {
      if (options.signal?.aborted) throw options.signal.reason;
      outcome = { outcome: 'unknown', missing: [this.stopped(e, timeout, limits.timeoutMs)], divergences: [] };
    } finally {
      if (view !== undefined) view.sealed = true;
      ended.abort(new InvalidOperation('replay: the replay has ended'));
    }
    return this.reportOf(id, domain, recording.outcome, outcome);
  }

  // A scan from an invalid instant reads nothing, which would pass for a window without changes. A future instant is
  // rebuilt from the current rows, with every change since the real decision counted before it.
  private outsideCalendar(at: Date, window: ReplayWindow, clockSkewMs: number): string | undefined {
    if (Number.isNaN(at.getTime())) return 'the recording has no valid instant';
    if (Number.isNaN(new Date(at.getTime() - window.beforeMs - 1).getTime())) return `the window of the recording, ${window.beforeMs} ms before ${at.toISOString()}, starts before the earliest instant a Date holds`;
    const ahead = at.getTime() - Date.now();
    if (ahead > clockSkewMs) return `the recording's instant ${at.toISOString()} is ${ahead} ms after this process's clock, past clockSkewMs ${clockSkewMs}`;
    return undefined;
  }

  private refused(reason: string): ReplayOutcome {
    return { outcome: 'unknown', missing: [{ input: 'record', reason }], divergences: [] };
  }

  private reportOf(id: string, domain: string, recorded: unknown, outcome: ReplayOutcome): ReplayReport {
    return { id, domain, ...verdictOf(recorded, outcome), ...(outcome.tree === undefined ? {} : { tree: outcome.tree }) };
  }

  /** A limit the replay ran into; anything else is a fault and rethrown. */
  private stopped(e: unknown, timeout: AbortSignal, timeoutMs: number): ReplayMissing {
    if (e instanceof ReplayBudgetExceeded) return { input: 'history-budget', key: e.limit, reason: `the replay read ${e.count} ${e.limit === 'maxChanges' ? 'changes' : 'keys'}, past its ${e.limit}` };
    // Only the timeout's own abort: a fault that happens to come after the deadline is still a fault.
    if (timeout.aborted && e === timeout.reason) return { input: 'timeout', reason: `the replay ran past timeoutMs ${timeoutMs}` };
    throw e;
  }

  /** The view of one replay, with the first error any of its reads rejected with and the reads still running. */
  private watched(view: StateView): Watched {
    const out: Watched = {
      view: {
        at: view.at,
        keys: (entity, ids) => this.noted(out, () => view.keys(entity, ids)),
        select: (entity, where) => this.noted(out, () => view.select(entity, where)),
      },
      reading: 0,
      sealed: false,
    };
    return out;
  }

  private async noted<T>(watch: Watched, read: () => Promise<T>): Promise<T> {
    if (watch.sealed) throw new InvalidOperation('replay: the replay has ended; its view of the state reads nothing more');
    watch.reading++;
    try {
      return await read();
    } catch (e) {
      watch.failure ??= { error: e };
      throw e;
    } finally {
      watch.reading--;
    }
  }
}

/** The replayer's answer, unless the signal aborts first; an answer or a rejection after that is dropped. */
async function abandonedOnAbort<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  let abort = (): void => undefined;
  const aborted = new Promise<undefined>((resolve) => {
    abort = () => resolve(undefined);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    const done = await Promise.race([work.then((answer) => ({ answer })), aborted]);
    // The replayer may answer in the same turn as the abort, ahead of it.
    if (done === undefined || signal.aborted) throw signal.reason;
    return done.answer;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
