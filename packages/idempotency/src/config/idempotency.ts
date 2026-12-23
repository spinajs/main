// Package config merges before the app's, so an app's db.Aliases.idempotency wins.
const idempotency = {
  db: {
    Aliases: {
      idempotency: 'default',
    },
  },
  idempotency: {
    store: 'OrmIdempotencyStore',
    lease: '30s',
    sweepBatch: 500,
    sweepEvery: '5m',
  },
};

export default idempotency;
