import type { BackoffParams, ThrottleParams } from '@spinajs/authn/contracts';

export type AppEnv = 'development' | 'test' | 'production' | 'staging';

type DeepPartial<T> = { readonly [K in keyof T]?: T[K] extends readonly unknown[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K] };

/**
 * Semantic overrides of design §22.5 (authn.*) plus http.csrf and http.throttle.ipv6Prefix; the factory applies them its own way.
 * `linking.jit` and `linking.byVerifiedEmail` apply globally and to the provider under test. `session.expiration` means
 * SlidingCappedExpiration with these minutes. `throttle` merges over DEFAULT_THROTTLE_PARAMS.
 */
export interface ConfigOverrides {
  readonly env?: AppEnv;
  readonly authn?: DeepPartial<{
    local: { reset: { revokeTokens: boolean } };
    login: { requireVerifiedAddress: boolean };
    session: { expiration: { ttl: number; maxLifetime: number }; pendingTtlSeconds: number };
    mfa: { policy: { force: boolean; methods: readonly string[] }; totp: { recoveryCodes: number } };
    throttle: Partial<ThrottleParams>;
    freshAuth: { maxAgeSeconds: number };
    token: { maxTtlDays: number; agentMaxTtlMinutes: number };
    keys: { assertion: { maxLifetimeSeconds: number; skewSeconds: number } };
    linking: { jit: boolean; byVerifiedEmail: boolean };
    impersonation: { requirePassword: boolean; requireMfa: boolean; maxMinutes: number; clockSkewSeconds: number };
    http: { trustProxy: number | readonly string[] | null };
  }>;
  readonly http?: { readonly csrf?: { readonly enabled?: boolean; readonly allowedOrigins?: readonly string[] }; readonly throttle?: { readonly ipv6Prefix?: number } };
}

export const UNTHROTTLED: BackoffParams = Object.freeze({ free: 1_000_000_000, baseDelayMs: 1, maxDelayMs: 1 });
