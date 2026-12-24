// Package config merges before the app's: an app's authz.abac keys win.
const abacConfig = {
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
