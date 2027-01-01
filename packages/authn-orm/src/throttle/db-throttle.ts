import { AuthnThrottle } from '@spinajs/authn/contracts';
import { authnAppEnv, checkThrottleParams } from '@spinajs/authn/env';
import type { AuthnConfigSource } from '@spinajs/authn/env';
import { StoreAuthnThrottle } from '@spinajs/authn/store-throttle';
import type { AuthnThrottleStore } from '@spinajs/authn/store-throttle';
import type { AuthnContext, ThrottleFlow, ThrottleKey, ThrottleParams } from '@spinajs/authn/contracts';
import { Config, Configuration, isDevOrTestEnv } from '@spinajs/configuration';
import '@spinajs/authn/register-schema';
import { Autoinject, Injectable, PerChildInstance } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log';
import { isNonEmptyString } from '@spinajs/util';
import { hmacSha256, processSecret } from '@spinajs/util/crypto';

import { checkedMs } from '../support/sql.js';
import { DbThrottleStore } from './db-throttle-store.js';
import type { DbThrottleStoreOptions } from './db-throttle-store.js';

export interface DbThrottleOptions {
  /** Overrides `authn.audit.hashKey.secret`; null: a random key of this process. */
  readonly hashKey?: string | null;
}

/**
 * Backoff per key, never a lock (A05, A06, H31), in `authn_throttle`, shared by every app instance. The rows, their
 * compare-and-set claims and the purge are a `DbThrottleStore`.
 *
 * Every time decision compares in SQL against values computed in Node (`ctx.now`, or the clock in `succeed`),
 * never SQL `now()`, and never against a datetime read back (lane note D10).
 *
 * Tested on sqlite and postgres. On MySQL and MSSQL the migration's `datetime` keeps whole seconds (MySQL) or
 * about 3 ms (MSSQL): undo may then miss, which keeps the extra count (more throttling), and a `baseDelayMs`
 * below one second is not supported there.
 *
 * `last_attempt_at` takes the caller's now, not the later of the two: with clocks skewed across instances, an
 * account-ip row can outlive the ip run it counted in by that skew, and a later success subtracts it from the new run.
 *
 * The hash key check (`checkConfiguration`) runs when AuthnService resolves. A process that resolves this throttle
 * without it (a worker, a CLI command) keys rows with a random key of the process when the key is unset.
 */
@PerChildInstance()
@Injectable(AuthnThrottle)
export class DbAuthnThrottle extends StoreAuthnThrottle {
  /** Never read: injecting it resolves the Orm, which binds the models, before the first query. */
  @Autoinject(Orm)
  protected Orm: Orm;

  @Config('authn.throttle')
  protected ConfiguredParams: ThrottleParams;

  @Config('authn.audit.hashKey.secret')
  protected ConfiguredHashSecret: string | null | undefined;

  @Logger('authn-orm')
  protected Log: Log;

  /** Never read: a `@Config` property needs the Configuration of the container resolved. */
  @Autoinject(Configuration)
  protected Configuration: Configuration;

  private rows: DbThrottleStore | undefined;

  /**
   * DI passes nothing and both values come from `@Config`. With `fixedParams` nothing is read from the configuration:
   * the hash key is `options.hashKey`. The rows live on the connection of the `AuthnThrottle` model.
   */
  constructor(private readonly fixedParams?: ThrottleParams, private readonly options: DbThrottleOptions = {}) {
    super();
    if (fixedParams) checkThrottleParams(fixedParams);
  }

  public get params(): ThrottleParams {
    return this.fixedParams ?? this.ConfiguredParams;
  }

  protected override get throttleName(): string {
    return 'DbAuthnThrottle';
  }

  /**
   * The authn service calls it at boot with its Configuration. Without the hash key this throttle uses (`options.hashKey`
   * or the `authn.audit.hashKey.secret` it reads) the rows are keyed with a random key of this process, which only a
   * development or test env of the booting configuration accepts.
   */
  public async checkConfiguration(booting: AuthnConfigSource): Promise<void> {
    if (this.hashSecret()) return;
    const env = authnAppEnv(booting);
    if (!isDevOrTestEnv(env)) {
      throw new InvalidOption(`DbAuthnThrottle: authn.audit.hashKey.secret is not set; outside development and test (env ${JSON.stringify(env ?? 'unset')}) the throttle rows must be keyed with a secret of the app`);
    }
  }

  /** The row key: base64url(HMAC-SHA256(hash key, `flow|kind|value`)); logins and addresses are personal data (SR-19). */
  public rowKey(flow: ThrottleFlow, key: ThrottleKey): string {
    checkKey(key);
    return hmacSha256(this.hashSecret() ?? processSecret(), `${flow}|${String(key.kind)}|${key.value}`, 'base64url');
  }

  /** Deletes up to one batch of stale rows (idle for resetAfterSeconds and delaying nobody); returns how many went. */
  public async purge(now: Date = new Date()): Promise<number> {
    const nowMs = checkedMs(now, 'DbAuthnThrottle.purge: now');
    return this.dbStore().purge(nowMs);
  }

  protected async store(): Promise<AuthnThrottleStore> {
    return this.dbStore();
  }

  protected keyId(flow: ThrottleFlow, key: ThrottleKey): string {
    return this.rowKey(flow, key);
  }

  // The Throttle checks only the keys a flow uses; here a bad key fails attempt and succeed even when the flow ignores its kind, and in a reset.
  protected override checkKeys(keys: readonly ThrottleKey[]): void {
    for (const key of keys) checkKey(key);
  }

  // checkedMs also bounds the date to what the datetime columns hold.
  protected override nowMs(ctx: AuthnContext, method: string): number {
    return checkedMs(ctx?.now, `DbAuthnThrottle.${method}: ctx.now`);
  }

  /** Protected seam: override to wrap or replace the store (tests use it to interleave or fail statements). */
  protected createStore(options: DbThrottleStoreOptions): DbThrottleStore {
    return new DbThrottleStore(options);
  }

  private dbStore(): DbThrottleStore {
    if (!this.rows) {
      this.rows = this.createStore({ resetAfterMs: this.params.resetAfterSeconds * 1000 });
      if (!this.fixedParams && !this.hashSecret()) {
        this.Log.warnOnce('random-hash-key', 'DbAuthnThrottle: authn.audit.hashKey.secret is not set, so throttle rows are keyed with a random key of this process: their counts end with the process and are not shared with other instances');
      }
    }
    return this.rows;
  }

  /** The secret the rows are keyed with, undefined when there is none. */
  private hashSecret(): string | undefined {
    const secret = this.options.hashKey !== undefined || this.fixedParams ? this.options.hashKey : this.ConfiguredHashSecret;
    return isNonEmptyString(secret) ? secret : undefined;
  }
}

function checkKey(key: ThrottleKey): void {
  if (typeof key?.value !== 'string') {
    throw new InvalidArgument(`DbAuthnThrottle: the value of a ${JSON.stringify(String(key?.kind))} key must be a string`);
  }
}
