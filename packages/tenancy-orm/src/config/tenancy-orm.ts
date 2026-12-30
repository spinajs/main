// Package config merges before the app's, so an app's db.Aliases.tenancy wins.
const tenancyOrm = {
  db: {
    Aliases: {
      tenancy: 'default',
    },
  },
  // tenancy.orm.rlsBypassRole and pool.AcquireTimeout are left out: unset is their default.
  tenancy: {
    // The schema has the same defaults; the Build command of @spinajs/cli reads tenancy.orm without loading it.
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
  },
};

export default tenancyOrm;
