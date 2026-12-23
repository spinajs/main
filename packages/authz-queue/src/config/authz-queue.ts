// Values equal the schema defaults (test/config-defaults.test.ts).
const authzQueue = {
  authz: {
    queue: {
      domain: 'root',
      stampedInitiatorWarning: true,
      systemTask: 'deny',
    },
  },
};

export default authzQueue;
