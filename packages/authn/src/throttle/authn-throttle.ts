import { Config } from '@spinajs/configuration';
import { DEFAULT_IPV6_PREFIX, isNonEmptyString, throttleIp } from '@spinajs/util';

import type { AuthnContext, IdentityRef } from '../contracts/credentials.js';
import type { PeekVerdict, ThrottleFlow, ThrottleKey } from '../contracts/throttle.js';

/** Backoff, never a lock (H31). MemoryAuthnThrottle (core), DbAuthnThrottle (authn-orm). */
export abstract class AuthnThrottle {
  /** Without `@spinajs/http` no schema checks it, and it is unset unless configured. */
  @Config('http.throttle.ipv6Prefix')
  protected Ipv6Prefix: number | undefined;

  /**
   * Counts the attempt and claims its slot atomically: before verification for interactive strategies, after a failure for
   * per-request ones (K5); a refused attempt is not counted (A05, A06).
   * A refusal means: verify nothing, answer as A02 with Retry-After = retryAfterSeconds.
   */
  public abstract attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }>;

  /**
   * Refuses as `attempt` would for a delay, counting nothing. Per-request credentials peek before verify and count only
   * their failures (K5), so parallel requests with a valid one never add up.
   *
   * The peek and the later count are not one step: a parallel burst is verified in full and adds one backoff step, not
   * one per request. That is safe only for credentials nobody can guess (tokens of 128 bits or more, asymmetric
   * signatures). `clean: true` lets the caller skip `succeed`; answer `false` when unsure.
   */
  public abstract peek(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext): Promise<PeekVerdict>;

  /** Resets the account key and removes that account's attempts from the IP key (A06). For 'reset' nothing is cleared; only time clears those keys (§22.13). Nor for 'register'. */
  public abstract succeed(keys: readonly ThrottleKey[], flow: ThrottleFlow): Promise<void>;

  /** The `ip` key of the client, or null without an address. An IPv6 client holds a whole prefix, so its addresses share one row (L3). */
  public ipKey(ctx: AuthnContext): ThrottleKey | null {
    return isNonEmptyString(ctx.ip) ? { kind: 'ip', value: throttleIp(ctx.ip, this.Ipv6Prefix ?? DEFAULT_IPV6_PREFIX) } : null;
  }

  /** The keys of the `mfa` and `reauth` flows: AuthnService, PasswordService.change and MFA enrolment share one budget (D14). */
  public identityKeys(id: IdentityRef, ctx: AuthnContext): ThrottleKey[] {
    const ip = this.ipKey(ctx);
    return [{ kind: 'account', value: id.id }, { kind: 'account-ip', value: `${id.id}|${ip?.value ?? ''}` }, ...(ip ? [ip] : [])];
  }
}
