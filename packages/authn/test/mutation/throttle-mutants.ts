import type { ThrottleFlowRules } from '@spinajs/throttle';

import { AuthnThrottle } from '../../src/index.js';
import type { ThrottleFlow, ThrottleKey, ThrottleParams } from '../../src/index.js';

const LOCK_MS = 15 * 60_000;

/** Mutant (SR-05): a fixed 15 minute lock after the free attempts, past any maxDelayMs. */
export class Lockout extends AuthnThrottle {
  protected rules(params: ThrottleParams): Record<string, ThrottleFlowRules> {
    const locking = Object.entries(super.rules(params)).map(([flow, rules]) => {
      const gates = Object.entries(rules.gates).map(([kind, { free }]) => [kind, { free, baseDelayMs: LOCK_MS, maxDelayMs: LOCK_MS }] as const);
      return [flow, { ...rules, gates: Object.fromEntries(gates) }] as const;
    });
    return Object.fromEntries(locking);
  }
}

/** Breaks D8: a success drops the whole ip row, other accounts' failures with it. */
export class SuccessClearsIp extends AuthnThrottle {
  async succeed(keys: readonly ThrottleKey[], flow: ThrottleFlow): Promise<void> {
    await super.succeed(keys, flow);
    const ips = keys.filter((k) => k.kind === 'ip').map((k) => `authn.${flow}|ip|${k.value}`);
    await this.Store.succeed(`authn.${flow}`, [], ips, Date.now());
  }
}
