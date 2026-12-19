import { NewInstance } from '@spinajs/di';
import type { OrmDriver } from './driver.js';
import type { IPoolOptions } from './interfaces.js';
import { ConnectionState } from './resilience.js';
import type { IConnectionResilienceOptions } from './resilience.js';

const STATE_CHANGE_TEMPLATE = 'connection ${connection} is ${state} (was ${previousState})';

/**
 * The life of one driver's connection. One instance per driver, reached as `driver.Lifecycle` and resolved from the
 * driver's container, so an application can register its own subclass there. The engine facts it needs stay on the
 * driver: `connect()`, `disconnect()`, `ping()`, `poolMetrics()` and `isRetryableError()`.
 */
@NewInstance()
export class ConnectionLifecycle {
  private _state: ConnectionState = ConnectionState.Disconnected;

  constructor(protected readonly driver: OrmDriver) {}

  /**
   * Current connection lifecycle state.
   */
  public get State(): ConnectionState {
    return this._state;
  }

  /**
   * Records a state transition and logs it. Repeat transitions to the same state are ignored. Engines call it from
   * `connect()` and `disconnect()`.
   *
   * @param lost - the connection went away rather than being closed by `disconnect()`; a lost one is logged at warn,
   * a closed one at debug. Ignored for every state other than `Disconnected`
   */
  public setState(state: ConnectionState, lost = false): void {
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
   * Effective pool settings: `Pool.*` when given, then the deprecated `PoolLimit` for `Max`,
   * then the defaults. Resolved in one place so every driver agrees on what "unset" means.
   */
  public resolvedPoolOptions(): Required<IPoolOptions> {
    const pool = this.driver.Options.Pool ?? {};

    return {
      Min: pool.Min ?? 0,
      Max: pool.Max ?? this.driver.Options.PoolLimit ?? 10,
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
}
