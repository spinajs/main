import { Injectable, PerChildInstance, SyncService } from '@spinajs/di';
import { InternalLogger } from '@spinajs/internal-logger';

/**
 * Runs the watch poll of the `configuration` table on a timer. A DI service, so the container's `dispose()` ends it; the
 * bootstrapper resolves it once the Orm is resolved, so the reverse-order dispose ends it before the Orm closes.
 */
@PerChildInstance()
@Injectable()
export class DbConfigWatcher extends SyncService {
  /** A count, not a flag: a poll started by hand after one `dispose()` still ends with the next. */
  private disposals = 0;

  private stopTimer: () => void = () => undefined;

  /** The poll the timer runs now, or the last one; never rejects. */
  private polling: Promise<void> = Promise.resolve();

  /** Whether `dispose()` was called; `start()` does nothing from then on. */
  public get Disposed(): boolean {
    return this.disposals > 0;
  }

  /**
   * Calls `poll` every `intervalMs`, each run scheduled once the previous one settled; a poll that fails is logged.
   * Replaces a running timer, whose poll in flight the new timer waits for before it counts down.
   */
  public start(poll: () => Promise<void>, intervalMs: number): void {
    this.stopTimer();
    if (this.Disposed) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const scheduleNext = () => {
      if (stopped) {
        return;
      }
      // A poll is no reason to stay alive: a server keeps its process running on its own, a script ends.
      timer = setTimeout(() => {
        this.polling = run();
      }, intervalMs).unref();
    };

    const run = async () => {
      try {
        await poll();
      } catch (err) {
        InternalLogger.error({ error: err }, 'Failed to refresh watched config values from db', 'configuration-db-source');
      }
      scheduleNext();
    };

    this.stopTimer = () => {
      stopped = true;
      clearTimeout(timer);
    };
    void this.polling.then(scheduleNext);
  }

  /** Taken by a poll before its query: the returned check is false once `dispose()` was called after that. */
  public untilDisposed(): () => boolean {
    const taken = this.disposals;
    return () => taken === this.disposals;
  }

  /**
   * Ends the timer for good: a later sweep starts nothing on this watcher, and a poll in flight applies nothing from now
   * on. Settles once a poll the timer was running has finished.
   */
  public async dispose(): Promise<void> {
    this.disposals++;
    this.stopTimer();
    await this.polling;
  }
}
