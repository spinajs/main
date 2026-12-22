// The schema defaults of the sections authz-orm owns; test/config-defaults.test.ts keeps them equal.
const authzOrm = {
  authz: {
    orm: {
      domain: 'root',
      accessField: '$access',
      requireHistory: false,
      rls: {
        session: false,
      },
    },
    changelog: {
      retentionDays: 400,
      policyVersion: 'record',
    },
    verify: {
      guardAdminWrites: false,
      assertions: 'authz.assertions.js',
      onUndecided: 'reject',
      bound: 3,
      timeoutMs: 10000,
    },
  },
};

export default authzOrm;
