import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { inRootContext } from './root-context.js';

export type TimerHandle = unknown;

export abstract class Clock {
  public abstract now(): number;
  public abstract setTimeout(fn: () => void, ms: number): TimerHandle;
  public abstract clearTimeout(handle: TimerHandle): void;
  public abstract setInterval(fn: () => void, ms: number): TimerHandle;
  public abstract clearInterval(handle: TimerHandle): void;

  public sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const onAbort = () => {
        this.clearTimeout(handle);
        resolve();
      };
      const handle = this.setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Waits until `work` settles, but at most `ms`. Never rejects: an error of `work` is for whoever else awaits it. */
  public async settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
    const ac = new AbortController();
    await Promise.race([work.catch(() => undefined), this.sleep(ms, ac.signal)]);
    ac.abort();
  }
}

/** Not `SystemClock`: DI caches by class name, and the authz package registers a `SystemClock` of its own. */
@Injectable(Clock)
export class DurableSystemClock extends Clock {
  public now(): number {
    return Date.now();
  }
  public setTimeout(fn: () => void, ms: number): TimerHandle {
    // Node runs a timer longer than this after 1 ms
    return setTimeout(fn, Math.min(ms, 2 ** 31 - 1));
  }
  public clearTimeout(handle: TimerHandle): void {
    clearTimeout(handle as NodeJS.Timeout);
  }
  public setInterval(fn: () => void, ms: number): TimerHandle {
    return setInterval(fn, ms);
  }
  public clearInterval(handle: TimerHandle): void {
    clearInterval(handle as NodeJS.Timeout);
  }
}

export abstract class DbTimeSource {
  public abstract read(): Promise<number>;
}

/** How old the offset may get before `DbClock.fresh()` has it read again. */
const REFRESH_AFTER_MS = 60_000;

@Singleton()
@Injectable()
export class DbClock {
  @Autoinject(Clock)
  protected Local: Clock;

  @Autoinject(DbTimeSource)
  protected Source: DbTimeSource;

  protected offsetMs = 0;
  protected syncedAt?: number;
  protected firstSync?: Promise<number>;

  public get offset(): number {
    return this.offsetMs;
  }

  public async sync(): Promise<number> {
    const db = await this.Source.read();
    // after the read: a wait for a connection must not put now() ahead, where a live lease of another replica looks expired
    this.syncedAt = this.Local.now();
    this.offsetMs = db - this.syncedAt;
    return db;
  }

  /**
   * `now()` for a caller without a loop that calls `sync()`. Waits only for the first read, and rejects when it fails.
   * A later one is not awaited and runs outside the caller's context: inside the caller's transaction a failed read
   * would abort that transaction on Postgres. Its error goes to `onRefreshError`; the old offset stays for a minute more.
   */
  public async fresh(onRefreshError: (error: unknown) => void): Promise<number> {
    const local = this.Local.now();
    if (this.syncedAt === undefined) {
      await (this.firstSync ??= this.sync().finally(() => (this.firstSync = undefined)));
    } else if (local - this.syncedAt >= REFRESH_AFTER_MS) {
      this.syncedAt = local;
      inRootContext(() => void this.sync().catch(onRefreshError));
    }
    return this.now();
  }

  public now(): number {
    return this.Local.now() + this.offsetMs;
  }
}
