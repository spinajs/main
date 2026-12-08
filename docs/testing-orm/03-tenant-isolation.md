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
refused kinds with their first error, and the caller decides which refusals it allows.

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
| `models` | `{ model, table, column }` per model: a model class, its table and its tenant column. Belongs-to targets first; the rows of these tables are deleted, in reverse order, before every run and once more after the property, so list every table `rows()` writes (a foreign key may refuse the delete otherwise). A model needs a primary key of one column. |
| `rows(tenant, size)` | Writes `size` (0 to 3; B always gets at least 1) units of rows for `tenant`. Called inside `runInTenant(tenant)`. A run fails when B has no row of a listed model whose tenant column holds B's id: every operation on it would be skipped. |
| `operations` | The kinds to draw from. Default: every kind. |
| `within(run)` | Wraps each operation, e.g. to run it as a database role under row level security. Default: as is. |
| `numRuns` | Runs of the property. Default `TENANT_ISOLATION_RUNS`, else 25. |
| `seed` | The fast-check seed, to replay a failure. |

A model that is not a model class, a table the model does not map, a column it does not declare, a key of more than
one column, one tenant twice or an unknown kind throws `InvalidArgument`.

## Operations

Every operation runs on one of the models, with keys of A's rows and of B's rows as bait. A write sets a column that is
neither the key, the tenant column, a foreign key nor a soft-delete or archive column, to a value copied from one of
A's rows, so no generator per column type is needed. A returned row is matched to its model by table, so a row a
discrimination map hydrates as another class is checked too. Each statement is judged before the next one runs, and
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
| `where-exist` | `whereExist(relation, function () { this.where(targetPk, bTargetKey) })`, to-many relations | |
| `join` | `leftJoin(relation)`, then `innerJoin(relation)`, to-one relations, each selecting the joined row's tenant column | every joined row; the inner join returns exactly A's rows whose key names a row of A |
| `model-less-select` | `driver.select().from(table).whereIn(pk, [...aKeys, ...bKeys])` | returns exactly `aKeys` |
| `update` | `M.update({ column: value }).whereIn(pk, [...aKeys, ...bKeys])` | |
| `update-or` | `M.update(...).where(pk, aKey).orWhere(pk, bKey)` | |
| `delete` | `M.destroy().whereIn(pk, [...aKeys, ...bKeys])` | |
| `insert` | `M.insert(<a row of A without its key and tenant column>)` | |
| `insert-foreign-tenant` | `M.insert(<a row of A without its key, tenant column B>)` | |
| `upsert` | `M.insert(<a row of B with its key, tenant column A>).onDuplicate(pk).update([column])` | |
| `model-less-update` | `driver.update().in(table).update(...).whereIn(pk, [...aKeys, ...bKeys])` | |
| `model-less-delete` | `driver.del().from(table).whereIn(pk, [...aKeys, ...bKeys])` | |

The kit reads the tables and plants its links through the driver: `driver.select().from(table)` and
`driver.del().from(table)` inside `runAcrossTenants()`, and `driver.execute(builder)` for a cross-tenant foreign key,
which sends the builder without the query middlewares (a tenant layer refuses such a key).

What it does not check: timing and existence oracles (an insert-or-ignore on another tenant's key changes no row and
is not caught), raw SQL and statements sent with `driver.execute()`.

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

`tenantIsolation()` resolves with `{ runs, refused, ran }`: `refused` maps each kind that threw at least once to its
first error as `Name: message`; `ran` counts the statements each kind ran, refused ones included. A kind the worlds
never gave rows or a relation to is not in `ran`: assert it is, so a kind you ask for is checked at least once. Compare
`refused` with the refusals the tenant layer documents, so a shape that starts throwing is noticed.
