import { AuthnThrottle } from '@spinajs/authn/contracts';
import { checkThrottleParams } from '@spinajs/authn/env';
import { StoreAuthnThrottle } from '@spinajs/authn/store-throttle';
import type { AuthnContext, ThrottleFlow, ThrottleKey, ThrottleParams } from '@spinajs/authn/contracts';
import { Config } from '@spinajs/configuration';
import '@spinajs/authn/register-schema';
import { Autoinject, Injectable, PerChildInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { ThrottleStore } from '@spinajs/throttle';
import { DbThrottleStore } from '@spinajs/throttle/db';

import { checkedMs } from '../support/sql.js';

/** The rows of the authn flows, which count as zero after `authn.throttle.resetAfterSeconds`. */
@PerChildInstance()
export class AuthnThrottleRows extends DbThrottleStore {
  @Config('authn.throttle.resetAfterSeconds')
  protected override ResetAfterSeconds: number;
}

/**
 * Backoff per key, never a lock (A05, A06, H31), shared by every app instance. The rows are those of `DbThrottleStore`,
 * which refuses to start without `throttle.secret` outside development and test.
 *
 * `last_attempt_at` takes the caller's now, not the later of the two: with clocks skewed across instances, an
 * account-ip row can outlive the ip run it counted in by that skew, and a later success subtracts it from the new run.
 */
@PerChildInstance()
@Injectable(AuthnThrottle)
export class DbAuthnThrottle extends StoreAuthnThrottle {
  @Autoinject(AuthnThrottleRows)
  protected Rows: AuthnThrottleRows;

  @Config('authn.throttle')
  protected ConfiguredParams: ThrottleParams;

  /** DI passes nothing and the limits come from `authn.throttle`. */
  constructor(private readonly fixedParams?: ThrottleParams) {
    super();
    if (fixedParams) checkThrottleParams(fixedParams);
  }

  public get params(): ThrottleParams {
    return this.fixedParams ?? this.ConfiguredParams;
  }

  protected override get throttleName(): string {
    return 'DbAuthnThrottle';
  }

  protected async store(): Promise<ThrottleStore> {
    return this.Rows;
  }

  protected keyId(flow: ThrottleFlow, key: ThrottleKey): string {
    return `authn.${flow}|${key.kind}|${key.value}`;
  }

  // The Throttle checks only the keys a flow uses; here a bad key fails attempt and succeed even when the flow ignores its kind, and in a reset.
  protected override checkKeys(keys: readonly ThrottleKey[]): void {
    for (const key of keys) checkKey(key);
  }

  // checkedMs also bounds the date to what the datetime columns hold.
  protected override nowMs(ctx: AuthnContext, method: string): number {
    return checkedMs(ctx?.now, `DbAuthnThrottle.${method}: ctx.now`);
  }
}

function checkKey(key: ThrottleKey): void {
  if (typeof key?.value !== 'string') {
    throw new InvalidArgument(`DbAuthnThrottle: the value of a ${JSON.stringify(String(key?.kind))} key must be a string`);
  }
}
