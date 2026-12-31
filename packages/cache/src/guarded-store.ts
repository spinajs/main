import { Log, Logger, Perf } from '@spinajs/log-common';
import { BrokenCircuitException, CircuitBreaker } from '@spinajs/util';
import type { CacheSettings, CacheStore, TagBump } from './contracts.js';
import { CACHE_METRICS } from './metrics.js';
import type { CacheErrorOp, CacheSkipReason } from './metrics.js';
import type { RefusedBumps } from './refused-bumps.js';

export type GuardSettings = Pick<CacheSettings, 'name' | 'breakerFailures' | 'breakerResetMs'>;

/** A store that may fail: a failure is counted, logged and answered with undefined, and a store that keeps failing is skipped for a while. */
export class GuardedStore {
  @Logger('cache')
  protected Log: Log;

  private readonly breaker: CircuitBreaker;

  /** `title` begins the log lines. `refused` may already hold bumps that this store did not get. */
  constructor(
    public readonly store: CacheStore,
    private readonly settings: GuardSettings,
    private readonly refused: RefusedBumps,
    private readonly title: string,
  ) {
    this.breaker = new CircuitBreaker({ ConsecutiveFailures: settings.breakerFailures, BreakDuration: settings.breakerResetMs });
  }

  /** What `run` answers; undefined when it failed or the store is not used now. */
  public async call<R>(op: CacheErrorOp, labels: Record<string, string>, run: (store: CacheStore) => Promise<R>): Promise<R | undefined> {
    // Asked before the breaker: nothing is sent to the store here, so it must not count as a call that succeeded.
    if (this.refused.waiting) return this.skipped('refused', labels);
    const before = this.breaker.state;
    let running = op;
    try {
      return await this.breaker.execute(async () => {
        if (this.refused.pending) {
          running = 'bump';
          if (!(await this.replay())) return this.skipped('refused', labels);
          running = op;
        }
        return run(this.store);
      });
    } catch (error) {
      if (error instanceof BrokenCircuitException) return this.skipped('breaker', labels);
      this.failed(running, labels, error, before === 'Closed' && this.breaker.state === 'Open');
      return running === op ? undefined : this.skipped('refused', labels);
    }
  }

  /** Not through the breaker: a skipped bump would leave entries valid that are not. A refused one is kept, and call() sends it first. */
  public async bump(bumps: readonly TagBump[], labels: Record<string, string>): Promise<void> {
    if (this.refused.pending) {
      this.refused.keep(bumps);
      await this.replay().catch((error: unknown) => this.failed('bump', labels, error));
      return;
    }
    // Kept only once refused: reads while this bump is on its way still use the store.
    try {
      await this.store.bump(bumps);
    } catch (error) {
      this.refused.keep(bumps);
      this.failed('bump', labels, error);
    }
  }

  private replay(): Promise<boolean> {
    return this.refused.replay((bumps) => this.store.bump(bumps));
  }

  private failed(op: CacheErrorOp, labels: Record<string, string>, error: unknown, opened = false): void {
    Perf.count(CACHE_METRICS.error, 1, { ...labels, op });
    const outcome = op === 'bump' ? 'kept; the store is not used until it is sent' : opened ? 'the store keeps failing and is skipped for a while' : 'read as a miss';
    try {
      this.Log.warn({ cache: this.settings.name, op, error }, `${this.title}: ${op} failed; ${outcome}`);
    } catch {
      // A logger that cannot write must not make this an error of the caller.
    }
  }

  private skipped(reason: CacheSkipReason, labels: Record<string, string>): undefined {
    Perf.count(CACHE_METRICS.skip, 1, { ...labels, reason });
    return undefined;
  }
}
