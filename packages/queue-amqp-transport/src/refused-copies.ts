import type { DeliveryDecision } from '@spinajs/queue';
import { backoffDelayMs } from '@spinajs/util';

/** A decision that puts a copy of the message on another queue before the original is acked. */
export type CopyDecision = Exclude<DeliveryDecision, { action: 'ack' }>;

const LONGEST_HOLD_MS = 60_000;
const HOLD = { free: 1, baseDelayMs: 1000, maxDelayMs: LONGEST_HOLD_MS };

/**
 * Retry copies and dead letters the broker refused, by delivery key, each with the decision a redelivery replays instead
 * of running the handler: the job row already counts the attempt, so a second run would count one that never happened,
 * and a row that is `dead` would ack the redelivery without a dead letter.
 */
export class RefusedCopies {
  private readonly rows = new Map<string, { refusals: number; decision: CopyDecision }>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  public decisionFor(key: string | undefined): CopyDecision | undefined {
    return key === undefined ? undefined : this.rows.get(key)?.decision;
  }

  /**
   * Counts the refusal and returns how long to hold the delivery: 1 s, doubled for each refusal in a row, at most 60 s.
   * A delivery without a key is not remembered and always waits 1 s.
   */
  public refuse(key: string | undefined, decision: CopyDecision): number {
    if (key === undefined) return backoffDelayMs(HOLD, 1);

    const row = { refusals: (this.rows.get(key)?.refusals ?? 0) + 1, decision };
    const delay = backoffDelayMs(HOLD, row.refusals);
    this.rows.set(key, row);
    // not back within the longest hold after its requeue: another consumer took the delivery, or it is gone
    this.later(delay + LONGEST_HOLD_MS, () => {
      if (this.rows.get(key) === row) this.rows.delete(key);
    });
    return delay;
  }

  public forget(key: string | undefined): void {
    if (key !== undefined) this.rows.delete(key);
  }

  /** Runs `run` after `delay` ms unless `clear()` comes first. The timer does not keep the process alive. */
  public later(delay: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, delay);
    timer.unref?.();
    this.timers.add(timer);
  }

  public clear(): void {
    this.timers.forEach((t) => clearTimeout(t));
    this.timers.clear();
    this.rows.clear();
  }
}
