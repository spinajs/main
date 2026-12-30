# orm-conformance (private)

Differential tests for the ORM. One corpus of cases runs on every target, and each target's results must equal
PGlite's (the postgres compilers on a real PostgreSQL, in process). Not published.

## Running

```bash
cd packages/orm-conformance
npm test                                                     # sqlite + PGlite
ORM_CONFORMANCE_POSTGRES=postgres://postgres:postgres@127.0.0.1:15432/test \
ORM_CONFORMANCE_MYSQL=mysql://root:root@127.0.0.1:13306/test \
ORM_CONFORMANCE_MSSQL='mssql://sa:yourStrong(!)Password@127.0.0.1:1433/test' \
npm test                                                     # + the docker-compose servers
```

`docker compose --profile test up -d postgres mysql mssql mssql-init` starts the servers. Each run drops and
recreates the `cf_*` tables in the given database.

## A case

```ts
defineCase({
  name: 'where-eq',                 // kebab-case, unique
  seed: BASE,                       // rows inserted into a freshly created fixture
  order: 'unordered',               // rows are sorted before comparison
  booleans: ['Active'],             // optional: keys whose 0/1 are booleans in raw rows
  expected: ['Ann', 'Dora'],        // optional: PGlite's result, pinned
  run: async () => (await CfUser.where('Age', 31)).map((u) => u.Name),
});
```

`run` returns plain data. A throw is recorded as `{ $error: '<error class>' }`, so an error that every dialect
raises agrees. Results are normalized before comparison: dates to ISO UTC strings, numeric strings to numbers,
bigints to strings, bytes to hex, object keys sorted.

`expected` pins PGlite's result, normalized like every result: the case fails when PGlite returns anything else. Without
it a case that throws the same error on every target agrees with itself, so a new case states it.

## The corpus

| File | Cases |
|---|---|
| `where.case.ts`, `null.case.ts` | operators, `IN` with an empty list, `NULL` handling |
| `order.case.ts`, `join.case.ts` | NULL ordering, multi-column order, offset, joins, `EXISTS` |
| `populate.case.ts` | has-many, belongs-to, many-to-many, nested, filtered |
| `aggregate.case.ts` | `COUNT`, `SUM/MIN/MAX`, fractional `AVG`, `GROUP BY`, `DISTINCT` |
| `types.case.ts` | datetimes, a date in a far-east zone, booleans, JSON, `LIKE` case and accents, collation order |
| `write.case.ts` | generated keys, also of a column with a converter, a unit-of-work graph, savepoints |
| `introspection.case.ts` | `schema().tableIndexes()` / `schema().tableForeignKeys()`, where the driver's flags are set |
| `expressions.case.ts`, `ago.case.ts` | epoch milliseconds, `concat`, row locks, relative time cut-offs |
| `stream.case.ts` | `stream()`: batches, early exit, batched `populate`, empty result, inside a transaction with a write in the loop |
| `keyset.case.ts` | `paginate()`: forward, backward, mixed directions, a row inserted between pages, a cursor of another order |
| `version.case.ts` | `@Version()`: insert, stale `update()`, stale `save()`, stale `destroy()` |

## Divergences

`divergences.json` lists accepted differences: `{ "case", "target", "reason", "issue" }`. PGlite embeds a newer
PostgreSQL than the CI `postgres` target's 16.6, so a `postgres` divergence caused only by the version is listed with a
reason that starts `PGlite PostgreSQL version <v> vs CI 16.6:` (`<v>` is PGlite's `SHOW server_version`). `issue` is the
GitHub issue that tracks it; `"pending"` until it is opened. The test `every accepted divergence links an opened issue`
fails on a pending entry only with `ORM_CONFORMANCE_REQUIRE_ISSUES=1`, which the `conformance` job sets; a plain
`npm test` prints the pending count and passes. A listed divergence that agrees again fails everywhere: remove its entry.

## CI

`.github/workflows/orm-conformance.yml`: the `conformance` job runs on pull requests (sqlite, PGlite, postgres 16.6,
mysql 8.4); `mssql-nightly` runs on a schedule (from `master`) and by `workflow_dispatch`, and is not a required check.
GitHub runs a `schedule` trigger only on the default branch, so until `v4` is the default branch the nightly job runs
only when dispatched.

The corpus is not where the drivers' own suites run. `build.yml` skips `orm-mysql` and `orm-mssql`
(`scripts/coverage/local-only.json`); the orm-mysql integration folder runs in `.github/workflows/migrations-mysql.yml`
(`mysql:8.0`), and the orm-mssql folder in `.github/workflows/orm-mssql.yml`. Both include the drivers' stream suites.
