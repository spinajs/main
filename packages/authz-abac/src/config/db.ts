// Package config merges before the app's, so an app's db.Aliases.authz and authz.abac keys win.
const abacConfig = {
  db: {
    Aliases: {
      authz: 'default',
    },
  },
  authz: {
    abac: {
      stores: ['ConfigPolicyStore'],
      policies: [],
      cache: {
        policiesCheckSeconds: 60,
      },
    },
  },
};

export default abacConfig;
