import 'mocha';
import type { AuthnContext, AuthnThrottle, BackoffParams, ThrottleFlow, ThrottleKey, ThrottleParams } from '@spinajs/authn/contracts';
import { bites } from '../src/behaviour/index.js';
import type { HarnessFactory } from '../src/behaviour/index.js';
import { throttleHarness } from './reference/harness.js';
import { ReferenceBackoffThrottle } from './reference/throttle.js';

/** M05b: reads the rows, awaits, then writes from the stale read. */
class NonAtomic extends ReferenceBackoffThrottle {
  async attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext) {
    const read = new Map([...this.rows].map(([k, r]) => [k, { ...r }]));
    await new Promise((r) => setImmediate(r));
    this.rows.clear();
    read.forEach((r, k) => this.rows.set(k, r));
    return super.attempt(keys, flow, ctx);
  }
}

/** M05c */
class CountsRefused extends ReferenceBackoffThrottle {
  protected onRefused(row: { attempts: number; lastMs: number; nextMs: number }, p: BackoffParams, nowMs: number): void {
    row.attempts += 1;
    row.lastMs = nowMs;
    row.nextMs = nowMs + this.delayMs(p, row.attempts);
  }
}

/** M06a */
class OffByOne extends ReferenceBackoffThrottle {
  protected delayMs(p: BackoffParams, n: number): number {
    return n < p.free ? 0 : Math.min(p.baseDelayMs * 2 ** (n - p.free + 1), p.maxDelayMs);
  }
}

/** M06b */
class NoCap extends ReferenceBackoffThrottle {
  protected delayMs(p: BackoffParams, n: number): number {
    return n < p.free ? 0 : p.baseDelayMs * 2 ** (n - p.free);
  }
}

/** M06c */
class SuccessClearsIp extends ReferenceBackoffThrottle {
  async succeed(keys: readonly ThrottleKey[], flow: ThrottleFlow): Promise<void> {
    await super.succeed(keys, flow);
    keys.filter((k) => k.kind === 'ip').forEach((k) => this.rows.delete(`${flow}|ip|${k.value}`));
  }
}

/** M06d */
class NoIdleReset extends ReferenceBackoffThrottle {
  constructor(params: ThrottleParams) {
    super({ ...params, resetAfterSeconds: Number.POSITIVE_INFINITY });
  }
}

/** M06e: account-ip gates like an account key. */
class AccountIpGates extends ReferenceBackoffThrottle {
  async attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext) {
    return super.attempt(
      keys.map((k) => (k.kind === 'account-ip' ? { kind: 'account', value: `aip|${k.value}` } : k)),
      flow,
      ctx,
    );
  }
}

const withThrottle =
  (make: (p: ThrottleParams) => AuthnThrottle): HarnessFactory =>
  (ctx) =>
    throttleHarness(ctx, make);
const throttle: HarnessFactory = (ctx) => throttleHarness(ctx);

describe('throttle mutation checks', function () {
  this.timeout(120_000);

  it('M05b non-atomic throttle', () =>
    bites(
      'A05 SR-05 parallel burst verifies only free attempts',
      throttle,
      withThrottle((p) => new NonAtomic(p)),
    ));
  it('M05c refused attempts counted', () =>
    bites(
      'A05 a refused attempt is neither counted nor delays later slots',
      throttle,
      withThrottle((p) => new CountsRefused(p)),
    ));
  it('M06a exponent n − free + 1', () =>
    bites(
      'A06 the login account key follows the backoff schedule',
      throttle,
      withThrottle((p) => new OffByOne(p)),
    ));
  it('M06b no cap', async () => {
    await bites(
      'A06 the login account key follows the backoff schedule',
      throttle,
      withThrottle((p) => new NoCap(p)),
    );
    await bites(
      'A06 SR-05 attacker cannot lock the owner out',
      throttle,
      withThrottle((p) => new NoCap(p)),
    );
  });
  it('M06c success clears the whole IP key', () =>
    bites(
      "A06 a success on an own account leaves other accounts' failures on the ip key",
      throttle,
      withThrottle((p) => new SuccessClearsIp(p)),
    ));
  it('M06d no idle reset', () =>
    bites(
      'A06 a key idle for resetAfterSeconds starts from zero',
      throttle,
      withThrottle((p) => new NoIdleReset(p)),
    ));
  it('M06e account-ip gates', () =>
    bites(
      'A06 account-ip gates nothing',
      throttle,
      withThrottle((p) => new AccountIpGates(p)),
    ));
});
