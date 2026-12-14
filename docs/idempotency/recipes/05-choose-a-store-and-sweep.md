# Choose where keys live and delete expired ones

Every claim and stored reply lives in an `IdempotencyStore`. The default keeps them in a database table that all replicas share; a single process can keep them in memory. Expired rows stay until a sweep deletes them. Pick the store, put its table where you want it, schedule the sweep, and extend a store when you need more than the shipped ones.

## When to use

- You set up `@spinajs/idempotency` for an app, a test suite or a tool without a database.
- The `__idempotency` table grows, or should live in another database than the business data.
- You want to observe or replace how keys are stored.

## What you need

- Packages: `@spinajs/idempotency`; `@spinajs/idempotency-scheduler` and `@spinajs/scheduler` for the scheduled sweep
- For the default store, an ORM driver and a connection for the table

## Steps

1. Import the package in the app entry, before the boot. The ORM reads the `__idempotency` model and migration when it resolves; an import after that leaves the table without either.

```ts
import '@spinajs/idempotency';
// with @spinajs/scheduler: registers the idempotency.sweep schedule
import '@spinajs/idempotency-scheduler';
```

2. Choose the store and its settings in the configuration. `OrmIdempotencyStore` is the default; map `db.Aliases.idempotency` to the connection that should hold the table (`default` unless you map it):

```ts
export default {
  db: {
    Aliases: { idempotency: 'ops' },
  },
  idempotency: {
    store: 'OrmIdempotencyStore',
    lease: '30s',
    sweepBatch: 500,
    sweepEvery: '5m',
  },
};
```

   One process without a database keeps the keys in memory instead:

```ts
export default {
  idempotency: { store: 'MemoryIdempotencyStore' },
};
```

3. Delete expired rows. With `@spinajs/idempotency-scheduler` imported, the builtin schedule `idempotency.sweep` does it every `idempotency.sweepEvery` on the leader replica. Without a scheduler, call `sweep()` from a timer you already have, until it answers 0:

```ts sample
import { DI } from '@spinajs/di';
import { IdempotencyService } from '@spinajs/idempotency';

export async function sweepIdempotencyKeys(): Promise<number> {
  const idempotency = await DI.resolve(IdempotencyService);
  let total = 0;
  for (let swept = await idempotency.sweep(); swept > 0; swept = await idempotency.sweep()) {
    total += swept;
  }
  return total;
}
```

## How it works

| Store | Shared by replicas | Survives a restart | Growth |
| --- | --- | --- | --- |
| `OrmIdempotencyStore` | yes | yes | Expired rows stay until a sweep deletes them |
| `MemoryIdempotencyStore` | no | no | Caps completed keys at 100 000: expired ones go first, then the oldest |

- `idempotency.store` is a class name. The service resolves the registered `IdempotencyStore` of that name when it starts.
- All lease and expiry times of the ORM store are database time, so replicas with skewed clocks agree. The service reads the database clock when it starts and before every sweep.
- A sweep deletes at most `idempotency.sweepBatch` rows: replies past their `ttl` and claims whose lease ended. It never deletes a live reply or a claim whose lease still runs.
- The configuration is checked at boot: a `lease` that is neither a duration above zero nor a positive number of milliseconds, a `sweepEvery` that is not a duration, or a `sweepBatch` below 1 fails it.

Every rule: [Stores](../README.md#stores), [Configuration](../README.md#configuration), [Sweeping](../README.md#sweeping). The schedule's runs, manual triggers and switch-off: [`@spinajs/idempotency-scheduler`](../../idempotency-scheduler/README.md).

## Variations

- **Extend a shipped store.** Register a subclass under `IdempotencyStore` and name it in `idempotency.store`. This one counts claims by outcome, so you can see how many calls were duplicates. Run the conformance suite from `@spinajs/idempotency/testing` against it in your tests:

```ts sample
import { Injectable } from '@spinajs/di';
import { IdempotencyStore, MemoryIdempotencyStore } from '@spinajs/idempotency';
import type { IdempotencyClaim, IdempotencyClaimOptions } from '@spinajs/idempotency';
import { describeIdempotencyStoreConformance } from '@spinajs/idempotency/testing';

/** Configure with idempotency.store: 'CountingIdempotencyStore'. */
@Injectable(IdempotencyStore)
export class CountingIdempotencyStore extends MemoryIdempotencyStore {
  public readonly Claims = { claimed: 0, running: 0, done: 0 };

  public async claim(key: string, opts: IdempotencyClaimOptions): Promise<IdempotencyClaim> {
    const claim = await super.claim(key, opts);
    this.Claims[claim.state]++;
    return claim;
  }
}

// in a mocha test file: a fresh store for every case
describeIdempotencyStoreConformance('CountingIdempotencyStore', () => new CountingIdempotencyStore());
```

- **Write a store for another backend.** Extend `IdempotencyStore` and implement `claim`, `renew`, `complete`, `release`, `peek` and `sweep`. Of many concurrent claims of a free key exactly one may answer `claimed`, and every write must check the claim's token. The conformance suite checks these rules and the others.

## Pitfalls

- **An import after the ORM resolved leaves the table without a model.** A lazy `import()` or a CLI command that loads the package late is too late. `ormModelRegistered(container)` answers `false` in that case, and `undefined` while the ORM is not resolved yet.
- **`@spinajs/idempotency` sweeps nothing by itself.** Without the scheduler package or your own loop, `__idempotency` keeps every expired row.
- **The memory store is per process.** Two replicas with `MemoryIdempotencyStore` each run a key once, so a key can run once per replica. Use it for tests and single-instance apps only.
- **A sweep interval is a duration string.** `sweepEvery: 300000` fails the configuration; write `'5m'`.

## See also

- [`@spinajs/idempotency`](../README.md)
- [`@spinajs/idempotency-scheduler`](../../idempotency-scheduler/README.md)
- [Guard a long operation with its lease](03-guard-a-long-operation.md): testing leases with a fake clock
