# @spinajs/orm-mssql

For editing this package. Behaviour: [docs/orm-mssql/README.md](../../docs/orm-mssql/README.md). Rules shared by all
drivers: [packages/orm-sql/CLAUDE.md](../orm-sql/CLAUDE.md).

`runQuery()` rewrites the text of every statement, so SQL that is right in `toDB()` can still reach the server changed.

## Test

From this directory, no server needed:
`npx mocha --config ../orm-sqlite/.mocharc.json test/errors.test.ts --grep "2627" --bail`. The own `.mocharc.json` adds
the whole suite to a file argument.

- These files connect to SQL Server on `localhost`: `*Server`, `mssql`, `captureRace`, `insertOrIgnore`, `likeLiteral`,
  `migrationLock`, `stream` and `stream-transaction` (`.test.ts`). Most `*Server` files skip without it, others fail.
- The server is `docker compose --profile test up -d mssql mssql-init` (repository root): port 1433, login `sa`, database
  `test`. CI runs the folder on SQL Server 2022 (`.github/workflows/orm-mssql.yml`).
- `mssql.test.ts` is left out in CI, because it truncates a table before it creates it: do not use it as a check. Put
  server cases in a `*Server.test.ts` file.

## Invariants

- **Every backtick is removed from every statement.** An inlined value or name that may hold one must be refused, as
  `MsSqlLiteralQuoter` and `otherCatalog()` do; removed silently, it reads or writes other data.
- **`toNamedParameters()` names `?` by position**, `@p0` first, and only as many as there are bindings. A batch that
  repeats a statement names the second copy itself with the same values, as `MsSqlInsertQueryCompiler.compile()` does.
- **One request per statement**: a request keeps its declared parameters. `ctx.request` is for savepoints only.
- **An insert result comes from the last result sets** (`INSERTED`, `KEYS_EXACT`), and an update count from
  `rowsAffected.at(-1)`. The counts and result sets of triggers come before them.
- **Keys go through `OUTPUT ... INTO @spinajs_keys`.** A bare `OUTPUT` fails on a table with a trigger, and
  `SCOPE_IDENTITY()` must be read before the insert into that table variable resets it.
- **`runQuery()` reads `Transactions.Ambient`, not `Current`**, and `ReroutesEndedTransaction` is `false`: a statement
  after the end of its transaction must fail in `mssql`, not run on the pool.
- **A row lock is a table hint**, written by `MsSqlSelectQueryCompiler.from()`. `rowLock()` returns an empty string, so
  code that only appends it takes no lock.
- **`MaxBindings` (2000) and `listThreshold` (200) keep a statement below 2100 parameters**, with room for two lists.
- **`msSqlLockResource()` is fixed**: two application versions with different names migrate at the same time.

## Where a change reaches further

- **This driver never retries or reconnects in `executeOnDb()`.** Page 02 of the docs has an application write its own.
- **Three places decide the schema of a table**: `msSqlTableName()` for queries and joins, `schemaPredicate()` for table
  information and exists checks, `tableSchemaName()` for keys and indexes. Change them together.
