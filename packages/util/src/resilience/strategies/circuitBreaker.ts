import { TimeSpan, TimeSpanLike } from '../../timespan.js';
import { Outcome, ResilienceStrategy, ShouldHandle, ShouldHandlePredicate, _capture, _resolveShouldHandle, _toTimeSpan, _unwrap } from '../core.js';
import { BrokenCircuitException, IsolatedCircuitException } from '../exceptions.js';

export type CircuitState = 'Closed' | 'Open' | 'HalfOpen' | 'Isolated';

/**
 * Allows manual control of a circuit breaker from the outside.
 * Pass an instance via {@link CircuitBreakerStrategyOptions.ManualControl}.
 */
export class CircuitBreakerManualControl {
  /** @internal */
  public _onIsolate?: () => void;
  /** @internal */
  public _onReset?: () => void;

  /**
   * Force the circuit open ( Isolated ). All calls are rejected until {@link reset}.
   */
  public isolate(): void {
    this._onIsolate?.();
  }

  /**
   * Close the circuit and reset its health metrics.
   */
  public reset(): void {
    this._onReset?.();
  }
}

export interface CircuitBreakerStrategyOptions<T> {
  /**
   * What errors / results count as failures. Defaults to "any exception".
   */
  ShouldHandle?: ShouldHandle<T>;

  /**
   * Opens after this many failures in a row, at least 1. No samples are kept then, and `FailureRatio`,
   * `MinimumThroughput` and `SamplingDuration` are not used.
   */
  ConsecutiveFailures?: number;

  /**
   * Failure ratio ( 0..1 ) within the sampling window that trips the circuit. Default 0.1.
   */
  FailureRatio?: number;

  /**
   * Minimum number of actions in the sampling window before the ratio is evaluated. Default 100.
   */
  MinimumThroughput?: number;

  /**
   * Length of the rolling window over which failures are measured. Default 30 seconds.
   */
  SamplingDuration?: TimeSpanLike;

  /**
   * How long the circuit stays open before allowing a trial call. Default 5 seconds.
   */
  BreakDuration?: TimeSpanLike;

  /**
   * Optional external control handle.
   */
  ManualControl?: CircuitBreakerManualControl;

  OnOpened?: (args: { Outcome?: Outcome<T>; BreakDuration: TimeSpan }) => void | Promise<void>;
  OnClosed?: () => void | Promise<void>;
  OnHalfOpened?: () => void | Promise<void>;
}

interface Sample {
  at: number;
  ok: boolean;
}

/**
 * Stops calling a failing dependency once a failure threshold is reached, giving it time to recover. One instance
 * guards one dependency, whatever its calls return.
 *
 * State machine: Closed -> Open ( on threshold ) -> HalfOpen ( after break duration )
 * -> Closed ( trial succeeds ) or Open ( trial fails ). Can be forced to Isolated via manual control.
 *
 * @example
 * const breaker = new CircuitBreaker({ ConsecutiveFailures: 5, BreakDuration: 10_000 });
 * const row = await breaker.execute(() => store.get(key)); // BrokenCircuitException while open
 */
export class CircuitBreaker<T = unknown> {
  private readonly consecutiveFailures: number | undefined;
  private readonly failureRatio: number;
  private readonly minimumThroughput: number;
  private readonly samplingDuration: TimeSpan;
  private readonly breakDuration: TimeSpan;
  private readonly shouldHandle: ShouldHandlePredicate<T>;

  private current: CircuitState = 'Closed';
  private samples: Sample[] = [];
  private failuresInRow = 0;
  private openedAt = 0;
  private trialUntil = 0;

  constructor(private readonly options: CircuitBreakerStrategyOptions<T> = {}) {
    this.consecutiveFailures = options.ConsecutiveFailures;
    this.failureRatio = options.FailureRatio ?? 0.1;
    this.minimumThroughput = options.MinimumThroughput ?? 100;
    this.samplingDuration = _toTimeSpan(options.SamplingDuration, TimeSpan.fromSeconds(30));
    this.breakDuration = _toTimeSpan(options.BreakDuration, TimeSpan.fromSeconds(5));
    this.shouldHandle = _resolveShouldHandle(options.ShouldHandle);

    if (options.ManualControl) {
      options.ManualControl._onIsolate = () => this.moveTo('Isolated');
      options.ManualControl._onReset = () => void this.close();
    }
  }

  /** `Open` lasts until the first call after the break: no timer moves the state. */
  public get state(): CircuitState {
    return this.current;
  }

  /**
   * Runs `call` unless the circuit is open, and counts its outcome.
   *
   * @throws BrokenCircuitException while the circuit is open, and while its trial call runs, for one `BreakDuration` at
   *   most; IsolatedCircuitException while it is isolated; otherwise what `call` rejects with
   */
  public async execute<R extends T>(call: () => Promise<R>): Promise<R> {
    if (this.current === 'Isolated') {
      throw new IsolatedCircuitException('Circuit is isolated and not allowing calls');
    }

    if (this.current === 'Open') {
      if (Date.now() - this.openedAt < this.breakDuration.totalMilliseconds) {
        throw new BrokenCircuitException('Circuit is open and not allowing calls');
      }
      this.moveTo('HalfOpen');
      await this.options.OnHalfOpened?.();
    }

    if (this.current === 'HalfOpen') {
      const now = Date.now();
      if (now < this.trialUntil) {
        throw new BrokenCircuitException('Circuit is half-open and a trial call is already in progress');
      }
      // For one break only: a trial that never settles must not keep the circuit from recovering.
      this.trialUntil = now + this.breakDuration.totalMilliseconds;
    }

    const startedIn = this.current;
    const outcome = await _capture(call, undefined);
    let isFailure: boolean;
    try {
      isFailure = await this.shouldHandle(outcome);
    } finally {
      if (startedIn === 'HalfOpen') {
        this.trialUntil = 0;
      }
    }

    // The state may have moved on while the call ran ( another call opened the circuit, or
    // ManualControl isolated / reset it ); a stale outcome must not drive the state machine.
    if (this.current === startedIn) {
      if (startedIn === 'HalfOpen' && !isFailure) {
        await this.close();
      } else if (startedIn === 'HalfOpen' || this.reachesThreshold(isFailure)) {
        await this.open(outcome);
      }
    }

    return _unwrap(outcome);
  }

  private async open(outcome: Outcome<T>): Promise<void> {
    this.moveTo('Open');
    this.openedAt = Date.now();
    await this.options.OnOpened?.({ Outcome: outcome, BreakDuration: this.breakDuration });
  }

  private async close(): Promise<void> {
    const wasOpen = this.current !== 'Closed';
    this.moveTo('Closed');
    if (wasOpen) {
      await this.options.OnClosed?.();
    }
  }

  private moveTo(state: CircuitState): void {
    this.current = state;
    this.samples = [];
    this.failuresInRow = 0;
    this.trialUntil = 0;
  }

  /** Records an outcome of the closed circuit; true when it has to open. */
  private reachesThreshold(isFailure: boolean): boolean {
    if (this.consecutiveFailures !== undefined) {
      this.failuresInRow = isFailure ? this.failuresInRow + 1 : 0;
      return this.failuresInRow >= this.consecutiveFailures;
    }

    const at = Date.now();
    const cutoff = at - this.samplingDuration.totalMilliseconds;
    this.samples = this.samples.filter((s) => s.at >= cutoff);
    this.samples.push({ at, ok: !isFailure });
    if (this.samples.length < this.minimumThroughput) {
      return false;
    }
    const failures = this.samples.reduce((acc, s) => acc + (s.ok ? 0 : 1), 0);
    return failures / this.samples.length >= this.failureRatio;
  }
}

/** A {@link CircuitBreaker} as a pipeline strategy; the breaker lives as long as the strategy. */
export function circuitBreakerStrategy<T>(options: CircuitBreakerStrategyOptions<T> = {}): ResilienceStrategy<T> {
  const breaker = new CircuitBreaker<T>(options);
  return (next) => (ctx) => breaker.execute(() => next(ctx));
}
