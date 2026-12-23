// Values equal the schema defaults (test/config-defaults.test.ts). No methods (unset audits every method) and no
// action (unset, the action is the route name).
const auditHttp = {
  audit: {
    http: {
      redact: ['password', 'token', 'secret', 'authorization', 'cookie', 'card'],
      includeBody: true,
      maxBodyBytes: 16384,
      trail: 'default',
      abortWaitMs: 30000,
      rules: [] as { match: string; action?: string; trail?: string }[],
    },
  },
};

export default auditHttp;
