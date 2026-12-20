// The config loader merges every .js under lib/config, so this folder holds this file only (no index barrel).
// No MFA step, MFA login method or forced role is listed here (the schema defaults apply: methods ['password'],
// forceForRoles []), no authn.throttle.ipv6Prefix (unset, http.throttle.ipv6Prefix applies), and no package ships
// authn.throttle.service: a config file loads whether or not its package is imported. Unset, the only registered
// throttle runs, or the only one besides MemoryAuthnThrottle (DbAuthnThrottle once authn-orm is imported). Values
// equal the schema and code defaults (test/boot/config-defaults.test.ts).
const authn = {
  authn: {
    strategies: [] as { name: string; service: string }[],
    mfa: {
      policy: {
        service: 'DefaultMfaPolicy',
        force: false,
      },
    },
    throttle: {
      login: { account: { free: 5, baseDelayMs: 1000, maxDelayMs: 60000 }, ip: { free: 20, baseDelayMs: 1000, maxDelayMs: 300000 } },
      mfa: { account: { free: 3, baseDelayMs: 1000, maxDelayMs: 300000 }, ip: { free: 20, baseDelayMs: 1000, maxDelayMs: 300000 } },
      reset: { account: { free: 1, baseDelayMs: 60000, maxDelayMs: 3600000 }, ip: { free: 5, baseDelayMs: 10000, maxDelayMs: 900000 } },
      reauth: { account: { free: 3, baseDelayMs: 1000, maxDelayMs: 300000 } },
      register: { account: { free: 3, baseDelayMs: 60000, maxDelayMs: 3600000 }, ip: { free: 10, baseDelayMs: 30000, maxDelayMs: 3600000 } },
      resetAfterSeconds: 86400,
      global: null as null | { free: number; baseDelayMs: number; maxDelayMs: number },
      memory: { sweepBatch: 8, fullRetrySeconds: 60, holdOffMs: 1000 },
    },
    freshAuth: {
      maxAgeSeconds: 300,
    },
    linking: {
      jit: false,
      byVerifiedEmail: false,
    },
    registration: { landing: 'none' },
    login: {
      requireVerifiedAddress: false,
    },
    impersonation: {
      requirePassword: true,
      requireMfa: true,
      maxMinutes: 60,
      clockSkewSeconds: 30,
    },
    audit: {
      listenerTimeoutMs: 2000,
    },
  },
};

export default authn;
