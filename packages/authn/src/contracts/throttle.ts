import type { BackoffParams } from '@spinajs/util';

export { backoffDelayMs } from '@spinajs/util';
export type { BackoffParams } from '@spinajs/util';

export interface ThrottleKey {
  readonly kind: 'ip' | 'account' | 'account-ip' | 'global' | (string & {});
  /** The caller passes the plain value; stores keep a keyed hash of it, since logins are personal data (SR-19). */
  readonly value: string;
}

export type ThrottleFlow = 'login' | 'mfa' | 'reset' | 'reauth' | 'register';

/** `clean`: no live row holds any of the keys, so a success has nothing to lower or clear and `succeed` may be skipped. */
export type PeekVerdict = { readonly allowed: true; readonly clean: boolean } | { readonly allowed: false; readonly retryAfterSeconds: number };

/** A key kind without params does not gate in that flow. */
export interface ThrottleFlowParams {
  readonly account?: BackoffParams;
  readonly ip?: BackoffParams;
}

export interface ThrottleParams {
  readonly login: ThrottleFlowParams;
  readonly mfa: ThrottleFlowParams;
  readonly reset: ThrottleFlowParams;
  readonly reauth: ThrottleFlowParams;
  readonly register: ThrottleFlowParams;
  readonly resetAfterSeconds: number;
  /** Off (null) unless configured: one attacker could slow every login. */
  readonly global?: BackoffParams | null;
}

export const THROTTLE_FLOWS: readonly ThrottleFlow[] = Object.freeze(['login', 'mfa', 'reset', 'reauth', 'register']);

const backoff = (free: number, baseDelayMs: number, maxDelayMs: number): BackoffParams => Object.freeze({ free, baseDelayMs, maxDelayMs });

/** Design §22.5 `authn.throttle`; the schema defaults equal it (test/boot/config-defaults.test.ts). */
export const DEFAULT_THROTTLE_PARAMS: ThrottleParams = Object.freeze({
  login: Object.freeze({ account: backoff(5, 1000, 60000), ip: backoff(20, 1000, 300000) }),
  mfa: Object.freeze({ account: backoff(3, 1000, 300000), ip: backoff(20, 1000, 300000) }),
  reset: Object.freeze({ account: backoff(1, 60000, 3600000), ip: backoff(5, 10000, 900000) }),
  reauth: Object.freeze({ account: backoff(3, 1000, 300000) }),
  register: Object.freeze({ account: backoff(3, 60000, 3600000), ip: backoff(10, 30000, 3600000) }),
  resetAfterSeconds: 86400,
  global: null,
});
