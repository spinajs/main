// Values equal the root defaults of AUTHZ_CONFIGURATION_SCHEMA (test/host/config-defaults.test.ts). Left to the schema:
// fields.neverRead and impersonation.protectedRoles, because config arrays concatenate and an app's list would add to
// the default instead of replacing it; admin.guard, because its switches would then require privilegedPermission from
// every app; decisionLog.captureInputs, whose unset value means "outside production only".
const authz = {
  authz: {
    combine: { default: { algorithm: 'deny-overrides' } },
    decisionLog: { mode: 'deny', allowSampleRate: 0.01, batch: { size: 100, flushMs: 1000 } },
    principals: { anonymous: { enabled: true }, companions: 'allow' },
    impersonation: { permission: 'user:impersonate' },
    fields: { write: { mode: 'strip' } },
    engine: { explain: false, modelTimeoutMs: 2000, maxDelegation: 2 },
    cache: { maxEntries: 10000, ttlSeconds: 60 },
    audit: { denials: true, runAs: true, unscoped: true },
    admin: { maxBatch: 100, backend: 'MemoryAuthzAdminBackend', permissions: {} },
    hooks: { check: false },
  },
};

export default authz;
