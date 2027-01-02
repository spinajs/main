import { AutoinjectNamedService, Config } from '@spinajs/configuration';
import { PerChildInstance, SyncService } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { THROTTLE_STORE, Throttle, ThrottleStore } from '@spinajs/throttle';
import type { ThrottleFlowRules } from '@spinajs/throttle';
import { DEFAULT_IPV6_PREFIX, isNonEmptyString, throttleIp } from '@spinajs/util';

import { THROTTLE_FLOWS } from '../contracts/throttle.js';
import type { AuthnContext, IdentityRef } from '../contracts/credentials.js';
import type { BackoffParams, PeekVerdict, ThrottleFlow, ThrottleKey, ThrottleParams } from '../contracts/throttle.js';
import '../register-schema.js';

type Verdict = { allowed: true } | { allowed: false; retryAfterSeconds: number };

// The store is shared with every other Throttle of the application.
const flowOf = (flow: ThrottleFlow): string => `authn.${flow}`;

function nowMs(ctx: AuthnContext): number {
  const ms = ctx?.now instanceof Date ? ctx.now.getTime() : NaN;
  if (!Number.isFinite(ms)) throw new InvalidArgument('AuthnThrottle: ctx.now must be a valid Date');
  return ms;
}

/** Backoff, never a lock (H31). Counts in the `ThrottleStore` that `throttle.service` names, with the limits of `authn.throttle`. */
@PerChildInstance()
export class AuthnThrottle extends SyncService {
  @AutoinjectNamedService('throttle.service', ThrottleStore, THROTTLE_STORE)
  protected Store: ThrottleStore;

  @Config('authn.throttle')
  protected Params: ThrottleParams;

  /** Without `@spinajs/http` no schema checks it, and it is unset unless configured. */
  @Config('http.throttle.ipv6Prefix')
  protected Ipv6Prefix: number | undefined;

  private waits: Throttle;

  public override resolve(): void {
    super.resolve();
    this.waits = new Throttle({ flows: this.rules(this.Params), store: this.Store, name: 'AuthnThrottle' });
  }

  /**
   * Counts the attempt and claims its slot atomically: before verification for interactive strategies, after a failure for
   * per-request ones (K5); a refused attempt is not counted (A05, A06).
   * A refusal means: verify nothing, answer as A02 with Retry-After = retryAfterSeconds.
   */
  public async attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext): Promise<Verdict> {
    return this.waits.attempt(keys, flowOf(flow), nowMs(ctx));
  }

  /**
   * Refuses as `attempt` would for a delay, counting nothing. Per-request credentials peek before verify and count only
   * their failures (K5), so parallel requests with a valid one never add up.
   *
   * The peek and the later count are not one step: a parallel burst is verified in full and adds one backoff step, not
   * one per request. That is safe only for credentials nobody can guess (tokens of 128 bits or more, asymmetric
   * signatures). `clean: true` lets the caller skip `succeed`; answer `false` when unsure.
   */
  public async peek(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext): Promise<PeekVerdict> {
    return this.waits.peek(keys, flowOf(flow), nowMs(ctx));
  }

  /** Resets the account key and removes that account's attempts from the IP key (A06). For 'reset' nothing is cleared; only time clears those keys (§22.13). Nor for 'register'. */
  public async succeed(keys: readonly ThrottleKey[], flow: ThrottleFlow): Promise<void> {
    await this.waits.succeed(keys, flowOf(flow), Date.now());
  }

  /** The `ip` key of the client, or null without an address. An IPv6 client holds a whole prefix, so its addresses share one row (L3). */
  public ipKey(ctx: AuthnContext): ThrottleKey | null {
    return isNonEmptyString(ctx.ip) ? { kind: 'ip', value: throttleIp(ctx.ip, this.Ipv6Prefix ?? DEFAULT_IPV6_PREFIX) } : null;
  }

  /** The keys of the `mfa` and `reauth` flows: AuthnService, PasswordService.change and MFA enrolment share one budget (D14). */
  public identityKeys(id: IdentityRef, ctx: AuthnContext): ThrottleKey[] {
    const ip = this.ipKey(ctx);
    return [{ kind: 'account', value: id.id }, { kind: 'account-ip', value: `${id.id}|${ip?.value ?? ''}` }, ...(ip ? [ip] : [])];
  }

  /**
   * login, mfa and reauth: account, ip and global gate; account-ip counts, and a success takes its attempts off the ip
   * row (D8) and clears account and account-ip. reset and register: the same gates and counts; a success clears nothing (§22.13).
   */
  protected rules(params: ThrottleParams): Record<string, ThrottleFlowRules> {
    const rules: Record<string, ThrottleFlowRules> = {};
    for (const flow of THROTTLE_FLOWS) {
      const { account, ip } = params[flow];
      const gates: Record<string, BackoffParams> = {};
      if (account) gates.account = account;
      if (ip) gates.ip = ip;
      if (params.global) gates.global = params.global;
      const onSuccess = { ...(ip ? { lower: [{ kind: 'ip', by: 'account-ip' }] } : {}), clear: ['account', 'account-ip'] };
      rules[flowOf(flow)] = { gates, ...(ip ? { counted: ['account-ip'] } : {}), ...(flow === 'reset' || flow === 'register' ? {} : { onSuccess }) };
    }
    return rules;
  }
}
