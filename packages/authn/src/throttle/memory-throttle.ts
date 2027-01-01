import { Injectable, Singleton } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { InvalidOperation } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { KeyedBackoff, MemoryThrottleStore } from '@spinajs/throttle';
import type { KeyedBackoffOptions } from '@spinajs/throttle';
import { deepFreeze } from '@spinajs/util';

import { AuthnThrottle, backoffDelayMs } from '../contracts/throttle.js';
import type { BackoffParams, ThrottleFlow, ThrottleKey, ThrottleParams } from '../contracts/throttle.js';
import { checkThrottleMaxRows, checkThrottleParams } from '../service/boot/env.js';
import { DEFAULT_THROTTLE_MAX_ROWS } from './params.js';
import type { ThrottleConfig } from './params.js';
import { StoreAuthnThrottle } from './store-throttle.js';
import type { AuthnThrottleStore } from './store-throttle.js';

export interface MemoryThrottleOptions {
  /** Overrides `authn.throttle.maxRows`. */
  readonly maxRows?: number;
}

interface Loaded {
  readonly params: ThrottleParams;
  readonly maxRows: number;
}

/** Tables with the limits of `authn.throttle`, not of `throttle`. */
class FlowTables extends MemoryThrottleStore {
  constructor(private readonly limits: Omit<KeyedBackoffOptions, 'onFull'>, private readonly onFull: (flow: ThrottleFlow) => void) {
    super();
  }

  protected override createTable(flow: string): KeyedBackoff {
    return new KeyedBackoff({ ...this.limits, onFull: () => this.onFull(flow as ThrottleFlow) });
  }
}

/**
 * Backoff per key, never a lock (A05, A06, H31), for a single app instance. `attempt` checks every gating key and
 * claims the slot with no `await` in between, so parallel attempts are atomic. Rows are keyed by an HMAC of
 * `flow|kind|value` under a random secret of the store (D7).
 *
 * Capacity: each flow has its own table of at most `maxRows` rows (schema default 1,000,000; a fresh login
 * attempt adds 3, 4 with `global`), so traffic in one flow never evicts another flow's rows. Each attempt sweeps a
 * few expired rows. When a table is full, rows that delay nobody at that moment are evicted, oldest last attempt first: first expired
 * rows and rows below their key's `free`, then rows deeper in backoff, which loses their count between two slots. A
 * row that is delaying is never evicted; when no row can go, attempts that need a new row are refused.
 * Internet-facing or multi-instance apps use `DbAuthnThrottle`.
 */
@Singleton()
@Injectable(AuthnThrottle)
export class MemoryAuthnThrottle extends StoreAuthnThrottle {
  @Config('authn.throttle')
  protected Throttle: ThrottleConfig;

  @Logger('authn-throttle')
  protected Log: Log;

  private memoryStore: MemoryThrottleStore | undefined;
  private loaded: Loaded | undefined;

  /** DI passes nothing and the limits come from `authn.throttle`; tests pass complete, trusted params. */
  constructor(private readonly explicit?: ThrottleParams, private readonly options: MemoryThrottleOptions = {}) {
    super();
    if (explicit) checkThrottleParams(explicit);
    if (options.maxRows !== undefined) checkThrottleMaxRows(options.maxRows);
  }

  public get params(): ThrottleParams {
    return this.explicit ?? this.configured.params;
  }

  protected override get throttleName(): string {
    return 'MemoryAuthnThrottle';
  }

  public get maxRows(): number {
    return this.options.maxRows ?? (this.explicit ? DEFAULT_THROTTLE_MAX_ROWS : this.configured.maxRows);
  }

  // Read once: the tables and their eviction assume fixed limits. The copy is frozen: Configuration hands out live objects.
  private get configured(): Loaded {
    if (!this.loaded) {
      if (!this.Throttle) throw new InvalidOperation('authn.throttle is unset: AUTHN_CONFIGURATION_SCHEMA is not registered');
      const { service: _service, maxRows, ipv6Prefix: _ipv6Prefix, ...params } = structuredClone(this.Throttle);
      this.loaded = { params: deepFreeze(params), maxRows };
    }
    return this.loaded;
  }

  protected async store(): Promise<AuthnThrottleStore> {
    return this.tables;
  }

  /** The flow's table, a read/patch seam for tests: overriding it to return another one does not steer the throttle. */
  protected limiter(flow: ThrottleFlow): KeyedBackoff {
    return this.tables.table(flow);
  }

  /** What the tables hold instead of `keyId`. */
  protected rowKey(id: string): string {
    return this.tables.rowKey(id);
  }

  private get tables(): MemoryThrottleStore {
    this.memoryStore ??= new FlowTables({ maxRows: this.maxRows, resetAfterMs: this.params.resetAfterSeconds * 1000, delay: (p, n) => this.delayMs(p, n) }, (flow) => this.reportFull(flow));
    return this.memoryStore;
  }

  protected delayMs(p: BackoffParams, n: number): number {
    return backoffDelayMs(p, n);
  }

  protected keyId(flow: ThrottleFlow, k: ThrottleKey): string {
    return `${flow}|${k.kind}|${k.value}`;
  }

  /** Once per full episode of a flow's table, again on the next scan when it throws; names no key. */
  protected reportFull(flow: ThrottleFlow): void {
    this.Log.warn({ maxRows: this.maxRows, flow }, 'MemoryAuthnThrottle: all ${maxRows} ${flow} rows delay someone; ${flow} attempts that need a new row are refused until one frees (authn.throttle.maxRows)');
  }
}
