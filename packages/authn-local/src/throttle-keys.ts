import { ipKey } from '@spinajs/authn/contracts';
import type { AuthnContext, ThrottleKey } from '@spinajs/authn/contracts';

/**
 * The `reset` flow's ip key. Callers without `ctx.ip` share one bucket rather than going unthrottled, so one caller's requests can
 * throttle every other caller that also omits it: HTTP callers must pass the trusted-proxy ip.
 */
export const resetIpKey = (ctx: AuthnContext, ipv6Prefix: number): ThrottleKey => ipKey(ctx, ipv6Prefix) ?? { kind: 'ip', value: 'unknown' };
