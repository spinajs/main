# @spinajs/orm-sql

For editing this package or an engine driver. Behaviour: [docs/orm-sql/README.md](../../docs/orm-sql/README.md); one
engine: `docs/orm-<engine>/`. Contracts and builders live in `packages/orm`.

Five drivers build on it: `orm-sqlite`, `orm-mysql`, `orm-mssql`, `orm-postgres`, and `orm-pglite`, which extends the
driver of `orm-postgres`. A change here changes the SQL of all of them that do not register their own class.

## Test

One file or one test, from the directory of this package or of a driver:
`npx mocha --config ../orm-sqlite/.mocharc.json test/<file>.test.ts --grep "<name>" --bail`. The borrowed config has no
`spec` glob; most own ones add the whole suite. `orm-pglite` also needs `--timeout 60000`. Drivers load this package
from `lib/`: rebuild it first.

- **Without a server:** this package, `orm-sqlite`, `orm-pglite`, `test/*.test.ts` of `orm-postgres`, of `orm-mysql`
  (except `mysql.test.ts`), and `orm-conformance` on SQLite and PGlite. In `orm-mssql` the files that connect to
  `localhost` need one: most `*Server.test.ts` skip themselves without it, the others and `mssql.test.ts` fail.
- **No pull request workflow runs the unit tests of `orm-mysql`**, so run the files that cover the changed SQL.
- A change of shared SQL needs an assertion on `toDB()` in each driver it reaches, and a case in
  `packages/orm-conformance/cases` when the result could differ. Give the case an `expected`: without it, the same error
  on every engine counts as agreement. Its Postgres, MySQL and MSSQL runs drop the `cf_*` tables of that database.

## Invariants

- **`SqlDriver.resolve()` leaves out on purpose the classes that emit MySQL SQL under a neutral `Sql*` name:** on
  duplicate, alter table and column, limit, truncate and default value. For table clone and event it registers the
  `Unsupported*` class. A driver registers the MySQL one itself where it is valid; in `SqlDriver` it would give MySQL SQL
  to an engine that lacks its own.
- **The last registration wins.** A driver registers after `super.resolve()`, in its own `Container`; a registration in
  the root container does not replace one.
- **Where, having, join, column, group and recursive compilers cannot be replaced through DI.** They are mixed in with
  `@use(...)` or built with `new SqlWhereCompiler()`. Vary them per engine through the statement classes.
- **Statement clones are built with `new`**, so nothing is injected: copy `Quoter`, point builder references at the
  `parent` argument, and override `clone()` in a driver subclass when the shared one names its class, or the clone falls
  back to the shared SQL.
- **`toDB()` can run several times, or only to print the SQL.** `build()` and `compile()` change nothing on the builder.
- **One binding per `?`, in the order of the text.** Names go through the injected `IdentifierQuoter`. Statements that
  cannot bind (views, events, DDL) write values through `LiteralQuoter`.
- **`executeOnDb()` of a driver** runs in `Transactions.withSessionSettings()`, converts dates with `toDriverParams()`,
  and throws `UniqueViolation`, `ConstraintViolation`, `DataException` or `OrmException`, not the error of the client
  library.
- **Affected rows are not comparable.** A MySQL upsert counts 2 for a changed row. Inserted keys come from `RETURNING`
  on PostgreSQL, PGlite and SQLite, from `insertId` on MySQL, and on MSSQL only for a one-row insert.

## Where a change reaches further

- **New SQL feature:** abstract token in `packages/orm`; here a shared class, or an `Unsupported*` class that throws,
  registered in `SqlDriver.resolve()`; an override in the `compilers.ts` or `statements.ts` of each driver that differs,
  registered in its `resolve()`; a flag in `supportedFeatures()` when an engine cannot do it; the table in
  `docs/orm-sql/07-adding-a-sql-dialect.md`.
- **An unset `supportedFeatures()` flag reads as false**, except `concurrentTransactions`. A driver that is not updated
  silently takes the fallback.
- **`orm-postgres` changes reach PGlite**, which has one session: nothing may wait for a second connection while a
  transaction is open. Its `src/sql-dialect.ts` is a separate copy; a column or result type changes in both.
- **The compiler evaluates `src/sql-dialect.ts` of a driver without loading it**, so the profile stays a literal. The
  `typed-sql` lint rule, `spinajs doctor` and schema diff use it.
- **MSSQL and MySQL have their own select compiler, MSSQL also its own delete compiler and where statement.** Check them
  when you change the shared one.
