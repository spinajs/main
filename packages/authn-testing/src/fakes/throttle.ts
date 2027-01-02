import { AuthnThrottle } from '@spinajs/authn/throttle';
import { DEFAULT_IPV6_PREFIX, throttleIp } from '@spinajs/util';
import type { AuthnContext, PeekVerdict, ThrottleFlow, ThrottleKey } from '@spinajs/authn/contracts';

/** A throttle built with `new`: it takes the IPv6 prefix as an argument, as it has no container to read `http.throttle.ipv6Prefix` from. */
export abstract class FakeThrottle extends AuthnThrottle {
  constructor(private readonly prefix: number = DEFAULT_IPV6_PREFIX) {
    super();
  }

  abstract override attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }>;
  abstract override peek(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext): Promise<PeekVerdict>;
  abstract override succeed(keys: readonly ThrottleKey[], flow: ThrottleFlow): Promise<void>;

  override ipKey(ctx: AuthnContext): ThrottleKey | null {
    return ctx.ip ? { kind: 'ip', value: throttleIp(ctx.ip, this.prefix) } : null;
  }
}

/** Scripted refusals only; the backoff reference lives in the kit's tests. */
export class RecordingThrottle extends FakeThrottle {
  readonly attempts: { keys: readonly ThrottleKey[]; flow: ThrottleFlow; ctx: AuthnContext }[] = [];
  readonly peeks: { keys: readonly ThrottleKey[]; flow: ThrottleFlow; ctx: AuthnContext }[] = [];
  readonly succeeds: { keys: readonly ThrottleKey[]; flow: ThrottleFlow }[] = [];
  private readonly refusals: number[] = [];

  /** The next `times` attempts (default 1) are refused with this delay. */
  refuse(retryAfterSeconds: number, times = 1): void {
    for (let i = 0; i < times; i++) {
      this.refusals.push(retryAfterSeconds);
    }
  }

  async attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
    this.attempts.push({ keys, flow, ctx });
    const retryAfterSeconds = this.refusals.shift();
    return retryAfterSeconds === undefined ? { allowed: true } : { allowed: false, retryAfterSeconds };
  }

  /** Takes no scripted refusal: those are for attempts. */
  async peek(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext): Promise<PeekVerdict> {
    this.peeks.push({ keys, flow, ctx });
    return { allowed: true, clean: false };
  }

  async succeed(keys: readonly ThrottleKey[], flow: ThrottleFlow): Promise<void> {
    this.succeeds.push({ keys, flow });
  }
}
