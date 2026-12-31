import { NewInstance } from '@spinajs/di';
import type { OrmDriver } from './driver.js';
import { OrmConnectionRemoved } from './exceptions.js';
import type { IDriverOptions, IPoolOptions } from './interfaces.js';
import { ORM_METRIC_KEY_ACQUIRE_SECONDS, ORM_METRIC_KEY_CONNECTION_STATE, ORM_METRIC_KEY_POOL_IN_USE, ORM_METRIC_KEY_POOL_SIZE, ORM_METRIC_KEY_POOL_WAITING, ormGauge, ormHistogram, ormMetrics } from './metrics.js';
import { backoffDelay, ConnectionState } from './resilience.js';
import { onceAsync, sleep } from '@spinajs/util';
import type { IConnectionResilienceOptions } from './resilience.js';

const STATE_CHANGE_TEMPLATE = 'connection ${connection} is ${state} (was ${previousState})';

/**
 * The life of one driver's connection: its state and settings, opening on first use, closing when idle, retiring, and
 * reconnecting after a transport failure; the periodic health probe and the pool metrics. One instance per driver, reached as `driver.Lifecycle` and resolved from the
 * driver's container, so an application can register its own subclass there. The engine facts it needs stay on the
 * driver: `connect()`, `disconnect()`, `ping()`, `poolMetrics()` and `isRetryableError()`.
 */
@NewInstance()
export class ConnectionLifecycle {
  private _state: ConnectionState = ConnectionState.Disconnected;

  /** Closed by `disconnect()`: no statement or probe may open the connection again, only a caller of `connect()`. */
  private _closed = false;

  constructor(protected readonly driver: OrmDriver) {}

  /**
   * Current connection lifecycle state.
   */
  public get State(): ConnectionState {
    return this._state;
  }

  /**
   * Records a state transition and logs it. Repeat transitions to the same state are ignored. Engines call it from
   * `connect()` and `disconnect()`: after `Disconnected` nothing reconnects until `Connected` is recorded.
   *
   * @param lost - the connection went away rather than being closed by `disconnect()`; a lost one is logged at warn,
   * a closed one at debug. Ignored for every state other than `Disconnected`
   */
  public setState(state: ConnectionState, lost = false): void {
    if (state === ConnectionState.Connected) this._closed = false;
    else if (state === ConnectionState.Disconnected && !lost) this._closed = true;

    if (this._state === state) {
      return;
    }

    const previous = this._state;
    this._state = state;

    const fields = { connection: this.driver.Options.Name, state, previousState: previous };
    if (state === ConnectionState.Connected) {
      this.driver.Log.info(fields, STATE_CHANGE_TEMPLATE);
    } else if (state === ConnectionState.Degraded || (state === ConnectionState.Disconnected && lost)) {
      this.driver.Log.warn(fields, STATE_CHANGE_TEMPLATE);
    } else if (state === ConnectionState.Disconnected) {
      this.driver.Log.debug(fields, STATE_CHANGE_TEMPLATE);
    } else {
      this.driver.Log.trace(fields, STATE_CHANGE_TEMPLATE);
    }
  }

  /**
   * Effective pool settings: `Pool.*` when given, then the defaults. Resolved in one place so every driver agrees on
   * what "unset" means.
   */
  public resolvedPoolOptions(): Required<IPoolOptions> {
    const pool = this.driver.Options.Pool ?? {};

    return {
      Min: pool.Min ?? 0,
      Max: pool.Max ?? 10,
      IdleTimeout: pool.IdleTimeout ?? 30000,
      AcquireTimeout: pool.AcquireTimeout ?? 10000,
    };
  }

  /**
   * Effective resilience settings with defaults applied.
   */
  public resolvedResilienceOptions(): Required<IConnectionResilienceOptions> {
    const r = this.driver.Options.Resilience ?? {};

    return {
      HealthCheckInterval: r.HealthCheckInterval ?? 30000,
      MaxRetries: r.MaxRetries ?? 5,
      RetryDelay: r.RetryDelay ?? 200,
      MaxRetryDelay: r.MaxRetryDelay ?? 5000,
    };
  }

  private _deferred: { prepare?: (options: IDriverOptions) => Promise<IDriverOptions> } | undefined;

  private _opening: Promise<void> | undefined;

  private _isOpen = false;

  private _closing: Promise<void> | undefined;

  private _retired = false;

  private _inFlight = 0;

  private _lastUse = 0;

  /** Bumped by every close: an open that started before it must not mark the connection open or reset a newer open. */
  private _generation = 0;

  /**
   * Makes this a connection that opens on first use: `connect()` runs before its first statement or transaction, after
   * `prepare`, whose result is merged into `Options`. `Orm.addConnection()` calls it before it hands the driver out.
   */
  public deferConnect(prepare?: (options: IDriverOptions) => Promise<IDriverOptions>): void {
    this._deferred = { prepare };
    this._lastUse = Date.now();
  }

  /** Added at run time (`deferConnect()` was called): it opens on first use and may be closed or removed. */
  public get Deferred(): boolean {
    return this._deferred !== undefined;
  }

  /** No statement and no outermost transaction of a deferred connection is running. */
  public get Idle(): boolean {
    return this._inFlight === 0;
  }

  /** When a deferred connection was registered, or last started or finished a statement: epoch milliseconds. */
  public get LastUse(): number {
    return this._lastUse;
  }

  /** `undefined` for a connection opened at boot; otherwise settles once the pool is open. */
  public opened(): Promise<void> | undefined {
    if (this._deferred === undefined) {
      return undefined;
    }

    if (this._retired) {
      return Promise.reject(this.removed());
    }

    this._lastUse = Date.now();
    return (this._opening ??= this.open(this._deferred));
  }

  /** Counts a long-running read (a cursor) as use of a deferred connection until the returned function is called. */
  public trackUse(): () => void {
    if (this._deferred === undefined) return () => undefined;
    this._inFlight++;
    return () => {
      this._inFlight--;
      this._lastUse = Date.now();
    };
  }

  /**
   * Runs `run` once a deferred connection is open and counts it as use. An open connection starts `run` in this turn, as
   * a boot connection does, so statement order and savepoint turns hold.
   */
  public whenOpen<R>(run: () => Promise<R>): Promise<R> {
    const opening = this.opened();
    if (opening === undefined) {
      return run();
    }

    // retire() may have run while this waited for the open
    return this.tracked(() => (this._isOpen ? run() : opening.then(() => (this._retired ? Promise.reject(this.removed()) : run()))));
  }

  /**
   * Closes a deferred connection nothing has used for `idleMs`; its next statement opens it again. Resolves with
   * whether it closed. A connection opened at boot is never closed here.
   */
  public async closeIfIdle(idleMs: number, now: number = Date.now()): Promise<boolean> {
    const opening = this._opening;
    if (opening === undefined || this._inFlight > 0 || now - this._lastUse < idleMs) {
      return false;
    }

    this._opening = undefined;
    this._isOpen = false;
    this._generation++;
    this._closing = opening
      .then(() => this.driver.disconnect())
      .then(
        () => undefined,
        (err: unknown) => {
          this.driver.Log?.warn({ error: err, connection: this.driver.Options.Name }, 'closing the idle connection ${connection} failed');
        },
      );
    await this._closing;
    return true;
  }

  /** Ends a deferred connection for good: the pool closes and later statements on this driver are refused. */
  public async retire(): Promise<void> {
    this._retired = true;
    this._isOpen = false;
    this._generation++;
    const opening = this._opening;
    this._opening = undefined;
    await opening?.catch(() => undefined);
    await this._closing;
    await this.driver.disconnect();
    this.driver.Transactions.releaseStorage();
    // the root container keeps every child until the child is disposed; a driver built outside DI has none
    await this.driver.Container?.dispose();
  }

  /**
   * Replaces the lost connection, once for everybody who lost it: take it before using the connection and call that one
   * after a failure. It does nothing when the connection was replaced since; a failed attempt is repeated by the next call.
   */
  private _reopen = this.nextReopen();

  private nextReopen(): () => Promise<void> {
    return onceAsync(async () => {
      await this.driver.connect();
      this._reopen = this.nextReopen();
    });
  }

  /**
   * Runs `operation`, and on a retryable transport failure reconnects and retries with bounded
   * exponential backoff. Query errors propagate on the first attempt untouched.
   */
  public async withReconnect<R>(operation: () => Promise<R>): Promise<R> {
    const { MaxRetries, RetryDelay, MaxRetryDelay } = this.resolvedResilienceOptions();
    let lastError: unknown;

    for (let attempt = 0; attempt <= MaxRetries; attempt++) {
      const reopen = this._reopen;
      try {
        const result = await operation();
        if (!this._closed) this.setState(ConnectionState.Connected);
        return result;
      } catch (err) {
        if (!this.driver.isRetryableError(err)) {
          throw err;
        }

        // a removed connection stays closed: nothing would ever close a pool opened here
        if (this._retired) {
          throw this.removed();
        }

        if (this._closed) throw err;

        lastError = err;
        // once the connection was replaced, its state is not for this statement to change
        if (reopen === this._reopen) this.setState(ConnectionState.Degraded);

        if (attempt === MaxRetries) {
          break;
        }

        const wait = backoffDelay(attempt, RetryDelay, MaxRetryDelay);
        this.driver.Log.warn({ error: err, connection: this.driver.Options.Name, attempt: attempt + 1, maxRetries: MaxRetries, wait }, 'connection ${connection} lost; reconnect attempt ${attempt}/${maxRetries} in ${wait}ms');
        await sleep(wait);
        if (this._closed) throw err;

        try {
          if (reopen === this._reopen) {
            this.setState(ConnectionState.Connecting);
            await reopen();
          }
        } catch (reconnectErr) {
          if (this._closed) throw err;
          this.driver.Log.warn({ error: reconnectErr, attempt: attempt + 1, connection: this.driver.Options.Name }, 'reconnect attempt ${attempt} for ${connection} failed');
          this.setState(ConnectionState.Degraded);
        }
      }
    }

    this.setState(ConnectionState.Disconnected, true);
    throw lastError;
  }

  private _healthCheckTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Starts the periodic health probe. Replaces the single startup `ping()` — a connection that
   * was healthy at boot tells you nothing about a pool holding sockets to a database that has
   * since restarted. No-op when `Resilience.HealthCheckInterval` is 0. Idempotent.
   */
  public startHealthCheck(): void {
    const { HealthCheckInterval } = this.resolvedResilienceOptions();

    if (HealthCheckInterval <= 0 || this._healthCheckTimer !== null) {
      return;
    }

    const timer = setInterval(() => {
      void this.runHealthCheck();
    }, HealthCheckInterval);
    // a browser timer (the electron renderer) is a number without unref()
    if (typeof timer.unref === 'function') timer.unref();
    this._healthCheckTimer = timer;
  }

  /**
   * Stops the periodic health probe. Idempotent.
   */
  public stopHealthCheck(): void {
    if (this._healthCheckTimer !== null) {
      clearInterval(this._healthCheckTimer);
      this._healthCheckTimer = null;
    }
  }

  /**
   * One health probe. A failed probe degrades the driver and attempts a single reconnect; it
   * never throws, because it runs on a timer with no caller to receive the error.
   */
  protected async runHealthCheck(): Promise<void> {
    this.publishPoolMetrics();

    const reopen = this._reopen;
    let alive: boolean;

    try {
      alive = await this.driver.ping();
    } catch {
      alive = false;
    }

    if (this._closed) return;

    if (alive) {
      this.setState(ConnectionState.Connected);
      return;
    }

    // a statement replaced the connection this probe used
    if (reopen !== this._reopen) return;

    this.setState(ConnectionState.Degraded);

    try {
      // The driver stays DEGRADED even when reconnecting succeeds: a fresh handle is not
      // evidence that queries work. Only the next successful probe promotes it back to
      // Connected — drivers whose own connect() verifies the link ( mysql takes and releases
      // a real connection ) set the state themselves.
      await reopen();
    } catch (err) {
      this.driver.Log.warn({ error: err, connection: this.driver.Options.Name }, 'health check reconnect for ${connection} failed');
    }
  }

  /**
   * Pushes the current pool state and connection state to the shared `Metrics` registry from
   * `@spinajs/telemetry-common`. Nothing has to be wired for this to work — `Metrics` owns a
   * private registry and `@spinajs/telemetry`'s `/metrics` endpoint renders that same singleton.
   */
  public publishPoolMetrics(): void {
    try {
      const metrics = ormMetrics();

      if (!metrics) {
        return;
      }

      const labels = { connection: this.driver.Options.Name };
      const pool = this.driver.poolMetrics();

      ormGauge(metrics, ORM_METRIC_KEY_POOL_SIZE).set(labels, pool.Size);
      ormGauge(metrics, ORM_METRIC_KEY_POOL_IN_USE).set(labels, pool.InUse);
      ormGauge(metrics, ORM_METRIC_KEY_POOL_WAITING).set(labels, pool.Waiting);
      ormGauge(metrics, ORM_METRIC_KEY_CONNECTION_STATE).set(labels, this.State === ConnectionState.Connected ? 1 : 0);
    } catch (err) {
      // Telemetry must never break a connection. This runs first on every health tick, so a
      // registry that throws — or a driver built outside DI, as tooling and tests do — would
      // otherwise stop the probe that follows it from ever running.
      this.driver.Log?.trace({ error: err, connection: this.driver.Options.Name }, 'publishing pool metrics for ${connection} failed');
    }
  }

  /**
   * Records one pool-acquire wait, in SECONDS ( prometheus convention ). Drivers that own a real
   * pool call this from the acquire callback; keeping the prom-client objects behind this method
   * is what stops every driver from needing to know about `@spinajs/telemetry-common`. Never
   * throws, for the same reason `publishPoolMetrics` never throws.
   */
  public observeAcquireSeconds(seconds: number): void {
    try {
      const metrics = ormMetrics();

      if (!metrics) {
        return;
      }

      ormHistogram(metrics, ORM_METRIC_KEY_ACQUIRE_SECONDS).observe({ connection: this.driver.Options.Name }, seconds);
    } catch (err) {
      this.driver.Log?.trace({ error: err, connection: this.driver.Options.Name }, 'observing pool acquire time for ${connection} failed');
    }
  }

  private removed(): OrmConnectionRemoved {
    return new OrmConnectionRemoved(`connection ${this.driver.Options.Name} was removed; look the connection up again`, this.driver.Options.Name);
  }

  private async open(deferred: { prepare?: (options: IDriverOptions) => Promise<IDriverOptions> }): Promise<void> {
    const generation = this._generation;
    try {
      await this._closing;
      if (deferred.prepare) {
        Object.assign(this.driver.Options, await deferred.prepare(this.driver.Options));
      }
      await this.driver.connect();
      if (generation === this._generation) this._isOpen = true;
    } catch (err) {
      if (generation === this._generation) this._opening = undefined;
      throw err;
    }
  }

  private async tracked<R>(run: () => Promise<R>): Promise<R> {
    const done = this.trackUse();
    try {
      return await run();
    } finally {
      done();
    }
  }
}
