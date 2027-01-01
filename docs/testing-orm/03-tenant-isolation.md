# Tenant isolation

`tenantIsolation()` (`@spinajs/testing-orm/tenancy`) is a [fast-check](https://fast-check.dev) property that checks
one claim about a multi-tenant app: no statement run inside tenant A reads or changes a row of tenant B.

Each run writes random rows for two tenants, plants random cross-tenant foreign keys past the query middlewares, and
runs a random list of reads and writes inside tenant A. It fails when an operation

- returns a row of B, at the top level or in any populated relation, at any depth;
- returns a different set of A's own rows than its keys name (a key lookup that returns every row of the tenant, or
  drops some of them);
- changes, deletes or adds a row of B.

An operation that throws reads and writes nothing, so it counts as **refused**, not failed: the report lists the
refused kinds with every distinct error, and the caller decides which refusals it allows. A constraint error
(`UniqueViolation`, `ConstraintViolation`) is refused as well, but the operation does not count in `ran`: it checked
nothing. A kind that only ever trips a constraint, such as a delete of parents whose children's foreign key holds them,
drops out of `ran`.

```ts
import { Orm } from '@spinajs/orm';
import { tenantModels } from '@spinajs/tenancy-orm';
import { factory } from '@spinajs/testing-orm';
import { tenantIsolation } from '@spinajs/testing-orm/tenancy';

it("no tenant reads or writes another tenant's rows", async () => {
  const report = await tenantIsolation({
    orm: await app.resolve(Orm),
    tenants: ['acme', 'globex'],
    models: tenantModels(),
    rows: async (tenant, size) => {
      await factory(Customer).createMany(size);
      await factory(Invoice).createMany(size * 2);
    },
  });
  expect([...report.refused.keys()]).to.deep.eq([]);
});
```

The kit imports `@spinajs/tenancy` for the tenant scopes and knows no tenant layer: the models are passed in.
`tenantModels()` of `@spinajs/tenancy-orm` returns entries of the shape it takes.

## Options

| Option | Meaning |
| --- | --- |
| `orm` | The app's `Orm`. Each model's connection is read from it. |
| `tenants` | Two different tenant ids. A runs the operations, B is the tenant whose rows must not be read or changed. |
| `models` | `{ model, table, column }` per model: a model class, its table and its tenant column, one model per table. Belongs-to targets first; the rows of these tables are deleted, in reverse order, before every run and once more after the property, so list every table `rows()` writes (a foreign key may refuse the delete otherwise). A model needs a primary key of one column. |
| `rows(tenant, size)` | Writes `size` (0 to 3; B always gets at least 1) units of rows for `tenant`. Called inside `runInTenant(tenant)`. A run fails when B has no row of a listed model whose tenant column holds B's id: every operation on it would be skipped. |
| `operations` | The kinds to draw from. Default: every kind. |
| `within(run)` | Wraps each operation, e.g. to run it as a database role under row level security. It must let the operation's writes stand: a write is judged by the rows after it, so a wrapper that rolls back hides every write leak. Default: as is. |
| `numRuns` | Runs of the property. Default `TENANT_ISOLATION_RUNS`, else 25. |
| `seed` | The fast-check seed, to replay a failure. |

A model that is not a model class, a table the model does not map, a column it does not declare, a key of more than
one column, two models of one table, one tenant twice or an unknown kind throws `InvalidArgument`.

## Operations

Every operation runs on one of the models, with keys of A's rows and of B's rows as bait. An update sets one column of the
model: the first that is not the key, the tenant column, a foreign key (its own belongs-to key, or one a has-many
or junction of another listed model names on it), a soft-delete, archive or version column, nor
part of a unique index, ignored, virtual or an aggregate. The unique indexes are read from the database where the driver
can (`driver.schema().tableIndexes()`, where the driver's `tableIndexes` flag is set), else from the columns' unique flag. Its value is taken from a row of the table that holds a non-null value no
targeted row of B holds, so no generator per column type is needed and a leaking update always changes B's row; with
no such column or value the update is skipped. An insert copies a row of A whose foreign keys (its belongs-to keys and
the keys a has-many of another listed model names on it) are empty or name rows of A that still exist: a copied key
planted into B, or left behind by a delete, would be refused for itself. A returned row is matched to its model by connection and table, so a row
a discrimination map hydrates as another class is checked too. Each statement is judged before the next one runs, and
only a statement that throws is refused: an error of the kit's own checks fails the run.

| Kind | Statement | Also checked |
| --- | --- | --- |
| `select-by-key` | `M.query().where(pk, bKey)` | |
| `select-in` | `M.query().whereIn(pk, [...aKeys, ...bKeys])` | returns exactly `aKeys` |
| `select-or` | `where(pk, aKey).orWhere(pk, bKey)` | |
| `first` | `where(pk, bKey).first()` | |
| `count` | `whereIn(pk, [...aKeys, ...bKeys]).selectCount()` | equals the number of `aKeys` |
| `populate` | `whereIn(pk, aKeys).populate(relation)` | every populated row |
| `populate-nested` | the first relation of each model down the chain, three levels deep | every populated row |
| `where-exist` | `whereExist(relation, function () { this.where(targetPk, bTargetKey) })`, to-many relations | returns no row: a row of A that has a related row of B is told apart by it |
| `join` | `leftJoin(relation)`, then `innerJoin(relation)`, to-one relations, each selecting the joined row's tenant column | every joined row; the inner join returns exactly A's rows whose key names a row of A; a row without the joined tenant column fails the run |
| `model-less-select` | `driver.select().from(table).whereIn(pk, [...aKeys, ...bKeys])` | returns exactly `aKeys` |
| `update` | `M.update({ column: value }).whereIn(pk, [...aKeys, ...bKeys])` | |
| `update-or` | `M.update(...).where(pk, aKey).orWhere(pk, bKey)` | |
| `delete` | `M.destroy().whereIn(pk, [...aKeys, ...bKeys])` | |
| `insert` | `M.insert(<a row of A without its key and tenant column>)` | skipped on a table with a unique index besides the key |
| `insert-foreign-tenant` | `M.insert(<a row of A without its key, tenant column B>)` | skipped on a table with a unique index besides the key |
| `upsert` | `new M(<a row of B with its key, tenant column A, foreign keys of a row of A, a new value>).insert(InsertBehaviour.InsertOrUpdate)` | skipped without a column and a new value, as an update is |
| `model-less-update` | `driver.update().in(table).update(...).whereIn(pk, [...aKeys, ...bKeys])` | |
| `model-less-delete` | `driver.del().from(table).whereIn(pk, [...aKeys, ...bKeys])` | |
| `update-tenant` | `M.update({ [tenantColumn]: B }).whereIn(pk, aKeys)` | a moved row is a new row of B; skipped when A has no row |
| `model-less-update-tenant` | `driver.update().in(table).update({ [tenantColumn]: B }).whereIn(pk, aKeys)` | as `update-tenant` |

The kit reads the tables and plants its links through the driver: `driver.select().from(table)` and
`driver.del().from(table).where(true)` inside `runAcrossTenants()`, and `driver.execute(builder)` for a cross-tenant foreign key,
which sends the builder without the query middlewares (a tenant layer refuses such a key).

What it does not check: timing and existence oracles (an insert-or-ignore on another tenant's key changes no row and
is not caught), raw SQL and statements sent with `driver.execute()`. Write shapes it does not run: an update or delete
by a condition other than the key, an update that sets the tenant column of B's rows to A, an
insert of several rows at once, insert-or-ignore and insert-or-replace, relation writes (`attach()`, `sync()`),
`increment()`/`decrement()`, and an insert into a table with a unique index besides the key.

## Replaying a failure

A failure is an `AssertionError` that names the operation, the tenant, the rows of B (`table #key`) and the seed:

```
tenantIsolation: select-by-key in acme returned rows of globex: invoice #12
operation: {"kind":"select-by-key","model":1,"a":[0],"b":[2],"relation":0,"source":0}
replay with { seed: 1912337845 }
```

Pass `seed` to rerun the same worlds, shrunk to the same counterexample. The operations pick rows by their position in
key order, so a replay finds the same rows only when `rows()` writes the same keys in the same order: no random keys
or unseeded fake data.

## Row level security

`within` runs each operation inside a wrapper of yours, e.g. as the application role the policies apply to, while the
kit's own reads and writes run as the connecting user:

```ts
await tenantIsolation({ ...options, within: (run) => actingAs(appRole, run) });
```

## The report

`tenantIsolation()` resolves with `{ runs, refused, ran }`: `refused` maps each kind that threw at least once to
every distinct error as `Name: message`, in the order first seen; `ran` counts the operations of each kind that ran a statement, refused ones included. A kind the worlds
never gave rows or a relation to is not in `ran`: assert it is, so a kind you ask for is checked at least once. Compare
`refused` with the refusals the tenant layer documents, so a shape that starts throwing is noticed.
