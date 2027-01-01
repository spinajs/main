import type { BackoffParams, KeyAlgorithm, PublicJwk, ThrottleParams } from '@spinajs/authn/contracts';

export type AppEnv = 'development' | 'test' | 'production' | 'staging';

type DeepPartial<T> = { readonly [K in keyof T]?: T[K] extends readonly unknown[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K] };

export interface JwtIssuerOverride {
  issuer: string;
  audience: string;
  /** One of `jwksUri` and `keys`. */
  jwksUri?: string;
  keys?: readonly (PublicJwk & { kid: string; alg: KeyAlgorithm })[];
  algorithms: readonly string[];
  clockSkewSeconds: number;
  subjectClaim: 'sub';
  provider: string;
  /** The issuer's own JIT switch (K6); off when left out. */
  linking?: { jit: boolean };
}

/**
 * Semantic overrides of design §22.5 (authn.*) plus http.*; the factory applies them its own way.
 * Secrets are the value itself, not a secret ref. `local.policy.blocklist` installs a blocklist hook that refuses exactly these strings.
 * `linking.jit` and `linking.byVerifiedEmail` apply globally and to the provider under test. `session.expiration` means
 * SlidingCappedExpiration with these minutes. `throttle` merges over DEFAULT_THROTTLE_PARAMS.
 */
export interface ConfigOverrides {
  readonly env?: AppEnv;
  readonly authn?: DeepPartial<{
    strategies: readonly { name: string; service: string }[];
    local: {
      hasher: { maxConcurrent: number; maxQueue: number };
      pepper: { secret: string | null; version: number };
      policy: { minLength: number; maxLength: number; rule: object | null; blocklist: readonly string[] | null };
      reset: { ttlSeconds: number; revokeTokens: boolean };
      invite: { ttlSeconds: number };
      verify: { ttlSeconds: number };
      emailCode: { ttlSeconds: number };
    };
    login: { requireVerifiedAddress: boolean };
    session: { expiration: { ttl: number; maxLifetime: number }; pendingTtlSeconds: number; allowMemoryStore: boolean };
    mfa: { policy: { force: boolean; methods: readonly string[] }; totp: { recoveryCodes: number } };
    throttle: Partial<ThrottleParams> & { ipv6Prefix: number };
    freshAuth: { maxAgeSeconds: number };
    token: { maxTtlDays: number; agentMaxTtlMinutes: number };
    jwt: { issuers: readonly JwtIssuerOverride[] };
    keys: { assertion: { maxLifetimeSeconds: number; skewSeconds: number } };
    linking: { jit: boolean; byVerifiedEmail: boolean };
    impersonation: { requirePassword: boolean; requireMfa: boolean; maxMinutes: number; clockSkewSeconds: number };
    http: { trustProxy: number | readonly string[] | null; csrf: { enabled: boolean; allowedOrigins: readonly string[]; unauthenticatedRoutes: readonly string[] } };
  }>;
  readonly http?: { readonly cors?: { readonly origins?: readonly string[] | null } };
}

export const UNTHROTTLED: BackoffParams = Object.freeze({ free: 1_000_000_000, baseDelayMs: 1, maxDelayMs: 1 });
