import { InvalidOption } from '@spinajs/exceptions';

import { THROTTLE_FLOWS } from '../../contracts/throttle.js';
import type { ThrottleParams } from '../../contracts/throttle.js';

// TODO: manual checking or env related stuff - should be removed
// manual checks - to schema validation or extend validation functions, env fallbacks etc - move into config file it should be explicit in config, not assumed by internal code

/**
 * `http.cookie.secret` as `@spinajs/http` ships it: public, so anyone can sign cookies with it. A copy, as this
 * package does not depend on `@spinajs/http`.
 */
export const AUTHN_PUBLIC_COOKIE_SECRET = '1234adreewD';

const atLeast = (v: unknown, min: number): boolean => Number.isInteger(v) && (v as number) >= min;

const refuse = (path: string, rule: string): never => {
  throw new InvalidOption(`authn.throttle.${path} ${rule}`);
};

function checkBackoff(p: unknown, at: string): void {
  if (typeof p !== 'object' || p === null) refuse(at, 'must be { free, baseDelayMs, maxDelayMs }');
  const b = p as Record<string, unknown>;
  for (const [key, min] of [['free', 0], ['baseDelayMs', 1], ['maxDelayMs', 1]] as const) {
    if (!atLeast(b[key], min)) refuse(`${at}.${key}`, `must be an integer of at least ${min}`);
  }
}

/**
 * The schema's throttle ranges, for limits that never go through it (constructor params): a zero or NaN delay, a zero
 * maxDelayMs or a zero resetAfterSeconds switches the backoff off. Throws InvalidOption naming the key.
 */
export function checkThrottleParams(params: ThrottleParams): void {
  const flows = params as unknown as Record<string, unknown> | null | undefined;
  for (const flow of THROTTLE_FLOWS) {
    const f = flows?.[flow];
    if (typeof f !== 'object' || f === null) refuse(flow, 'must be an object');
    const { account, ip } = f as Record<string, unknown>;
    checkBackoff(account, `${flow}.account`);
    if (ip !== undefined) checkBackoff(ip, `${flow}.ip`);
  }
  if (params.global !== undefined && params.global !== null) checkBackoff(params.global, 'global');
  if (!atLeast(params.resetAfterSeconds, 1)) refuse('resetAfterSeconds', 'must be an integer of at least 1');
}

/** A NaN or infinite row cap of a constructor option never fills, so the memory throttle would grow without bound. */
export function checkThrottleMaxRows(maxRows: unknown): void {
  if (!atLeast(maxRows, 1)) refuse('maxRows', 'must be a positive integer');
}
