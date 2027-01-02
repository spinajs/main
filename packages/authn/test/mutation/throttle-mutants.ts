import { MemoryAuthnThrottle } from '../../src/index.js';
import type { AuthnContext, BackoffParams, ThrottleFlow, ThrottleKey, ThrottleParams } from '../../src/index.js';

/** Mutant (SR-05): a fixed 15 minute lock after the free attempts, past any maxDelayMs. */
export class Lockout extends MemoryAuthnThrottle {
  protected delayMs(p: BackoffParams, n: number): number {
    return n < p.free ? 0 : 15 * 60_000;
  }
}

/** Breaks D8: a success drops the whole ip row, other accounts' failures with it. */
export class SuccessClearsIp extends MemoryAuthnThrottle {
  async succeed(keys: readonly ThrottleKey[], flow: ThrottleFlow): Promise<void> {
    await super.succeed(keys, flow);
    for (const k of keys) if (k.kind === 'ip') this.limiter(flow).delete(this.keyId(flow, k));
  }
}

/** Mutant (A05): checks first and counts later, so parallel attempts pass the same check. */
export class ChecksBeforeCounting extends MemoryAuthnThrottle {
  async attempt(...args: Parameters<MemoryAuthnThrottle['attempt']>): ReturnType<MemoryAuthnThrottle['attempt']> {
    const verdict = await this.peek(...args);
    if (!verdict.allowed) return verdict;
    await super.attempt(...args);
    return { allowed: true };
  }
}

/** Mutant (A05): a refused attempt is counted too, in the slot it was told to wait for. */
export class CountsRefused extends MemoryAuthnThrottle {
  async attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext): ReturnType<MemoryAuthnThrottle['attempt']> {
    const verdict = await super.attempt(keys, flow, ctx);
    if (!verdict.allowed) await super.attempt(keys, flow, { ...ctx, now: new Date(ctx.now.getTime() + verdict.retryAfterSeconds * 1000) });
    return verdict;
  }
}

/** Mutant (A06): the first delay is already doubled. */
export class DoublesTooEarly extends MemoryAuthnThrottle {
  protected delayMs(p: BackoffParams, n: number): number {
    return n < p.free ? 0 : super.delayMs(p, n + 1);
  }
}

/** Mutant (A06): the delay grows past maxDelayMs. */
export class NoCap extends MemoryAuthnThrottle {
  protected delayMs(p: BackoffParams, n: number): number {
    return super.delayMs({ ...p, maxDelayMs: Number.MAX_SAFE_INTEGER }, n);
  }
}

/** Mutant (A06): an idle key never starts from zero. */
export class NoIdleReset extends MemoryAuthnThrottle {
  constructor(params: ThrottleParams) {
    super({ ...params, resetAfterSeconds: 10 * 365 * 86_400 });
  }
}

/** Mutant (A06): an account-ip key delays like an account key. */
export class AccountIpGates extends MemoryAuthnThrottle {
  async attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext): ReturnType<MemoryAuthnThrottle['attempt']> {
    const gating = keys.map((k) => (k.kind === 'account-ip' ? { kind: 'account', value: `account-ip ${k.value}` } : k));
    return super.attempt(gating, flow, ctx);
  }
}
