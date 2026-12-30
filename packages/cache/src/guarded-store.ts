import { Log, Logger, Perf } from '@spinajs/log-common';
import { BrokenCircuitException, CircuitBreaker, onceAsync } from '@spinajs/util';
import type { CacheSettings, CacheStore, TagBump } from './contracts.js';
import { CacheConfigError } from './errors.js';
import { CACHE_METRICS } from './metrics.js';
import type { CacheErrorOp, CacheSkipReason } from './metrics.js';
import { RefusedBumps } from './refused-bumps.js';

export type GuardSettings = Pick<CacheSettings, 'name' | 'maxTtlMs' | 'breakerFailures' | 'breakerResetMs'>;

/**
 * A store that may fail, opened by the first call that needs it. A failure is counted, logged and answered with
 * undefined, a store that keeps failing is skipped for a while, and a bump it could not take is kept and sent first.
 */
export class GuardedStore {
  @Logger('cache')
  protected Log: Log;

  private readonly breaker: CircuitBreaker;
  private readonly refused: RefusedBumps;
  private readonly opened: () => Promise<CacheStore>;
  private store: CacheStore | undefined;
  private unopenableSaid = false;

  /** `title` begins the log lines. A failed `open` is not kept: the next call opens again. */
  constructor(
    open: () => Promise<CacheStore>,
    private readonly settings: GuardSettings,
    private readonly title: string,
  ) {
    this.opened = onceAsync(async () => (this.store = await open()));
    this.refused = new RefusedBumps(settings.maxTtlMs);
    this.breaker = new CircuitBreaker({ ConsecutiveFailures: settings.breakerFailures, BreakDuration: settings.breakerResetMs });
  }

  /** What `run` answers; undefined when the store could not be opened, failed or is not used now. A CacheConfigError of the opening is thrown. */
  public async call<R>(op: CacheErrorOp, labels: Record<string, string>, run: (store: CacheStore) => Promise<R>): Promise<R | undefined> {
    const store = await this.usable(labels);
    if (store === undefined) return undefined;
    // Asked before the breaker: nothing is sent to the store here, so it must not count as a call that succeeded.
    if (this.refused.waiting) return this.skipped('refused', labels);
    const before = this.breaker.state;
    let running = op;
    try {
      return await this.breaker.execute(async () => {
        if (this.refused.pending) {
          running = 'bump';
          if (!(await this.replay(store))) return this.skipped('refused', labels);
          running = op;
        }
        return run(store);
      });
    } catch (error) {
      if (error instanceof BrokenCircuitException) return this.skipped('breaker', labels);
      this.failed(running, labels, error, before === 'Closed' && this.breaker.state === 'Open');
      return running === op ? undefined : this.skipped('refused', labels);
    }
  }

  /** Not through the breaker: a skipped bump would leave entries valid that are not. One the store could not take is kept, and call() sends it first. Never throws. */
  public async bump(bumps: readonly TagBump[], labels: Record<string, string>): Promise<void> {
    let store: CacheStore;
    try {
      store = await this.opened();
    } catch (error) {
      if (error instanceof CacheConfigError) return this.unopenable(error);
      this.refused.keep(bumps);
      return this.failed('bump', labels, error);
    }
    if (this.refused.pending) {
      this.refused.keep(bumps);
      await this.replay(store).catch((error: unknown) => this.failed('bump', labels, error));
      return;
    }
    // Kept only once refused: reads while this bump is on its way still use the store.
    try {
      await store.bump(bumps);
    } catch (error) {
      this.refused.keep(bumps);
      this.failed('bump', labels, error);
    }
  }

  /** Drops what the store holds in this process's memory; one that is not open yet holds nothing. Never throws. */
  public async clearLocal(): Promise<void> {
    try {
      await this.store?.clearLocal();
    } catch (error) {
      this.warn({ error }, 'dropping its entries in memory failed');
    }
  }

  /** Counts and logs a failure that is answered as a miss. */
  public failed(op: CacheErrorOp, labels: Record<string, string>, error: unknown, opened = false): void {
    Perf.count(CACHE_METRICS.error, 1, { ...labels, op });
    const outcome = op === 'bump' ? 'kept; the store is not used until it is sent' : opened ? 'the store keeps failing and is skipped for a while' : 'read as a miss';
    this.warn({ op, error }, `${op} failed; ${outcome}`);
  }

  private async usable(labels: Record<string, string>): Promise<CacheStore | undefined> {
    try {
      return await this.opened();
    } catch (error) {
      if (error instanceof CacheConfigError) throw error;
      this.failed('open', labels, error);
      return undefined;
    }
  }

  /** A store this process cannot open (its package is not imported here) misses every invalidation; said once. */
  private unopenable(error: CacheConfigError): void {
    if (this.unopenableSaid) return;
    this.unopenableSaid = true;
    this.warn({ error }, 'its store cannot be opened in this process, so invalidations here do not reach it');
  }

  private replay(store: CacheStore): Promise<boolean> {
    return this.refused.replay((bumps) => store.bump(bumps));
  }

  private warn(fields: Record<string, unknown>, text: string): void {
    try {
      this.Log.warn({ cache: this.settings.name, ...fields }, `${this.title}: ${text}`);
    } catch {
      // A logger that cannot write must not make this an error of the caller.
    }
  }

  private skipped(reason: CacheSkipReason, labels: Record<string, string>): undefined {
    Perf.count(CACHE_METRICS.skip, 1, { ...labels, reason });
    return undefined;
  }
}
