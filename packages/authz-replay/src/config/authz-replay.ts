// Package config merges before the app's, so an app's own audit.trails['authz-state'] entry wins. The table sits on
// the authz connection, where the stores whose rows it records write.
const authzReplay = {
  audit: {
    trails: {
      'authz-state': {
        table: 'authz_state_history',
        connection: 'authz',
        retentionDays: 400,
      },
    },
  },
};

export default authzReplay;
