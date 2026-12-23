// Package config merges before the app's, so an app's db.Aliases.tenancy wins.
const tenancyOrm = {
  db: {
    Aliases: {
      tenancy: 'default',
    },
  },
  // tenancy.orm.rlsBypassRole and pool.AcquireTimeout are left out: unset is their default.
  tenancy: {
    orm: {
      isolation: 'row',
      column: 'tenant_id',
      rls: false,
      maxOpenPlacements: 200,
      idleCloseMs: 300000,
      pool: {
        Min: 0,
        Max: 2,
        IdleTimeout: 10000,
      },
    },
    lifecycle: {
      drainMs: 900000,
    },
    migrations: {
      onPending: 'reject',
      concurrency: 4,
    },
  },
};

export default tenancyOrm;
