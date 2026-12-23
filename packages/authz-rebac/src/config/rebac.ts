// Package config merges before the app's: an app's authz.rebac keys win.
const rebac = {
  authz: {
    rebac: {
      store: 'DbTupleStore',
      limit: { maxDepth: 8, maxCalls: 10_000 },
      namespaces: {},
      permissions: {},
      caveats: {},
    },
  },
};

export default rebac;
