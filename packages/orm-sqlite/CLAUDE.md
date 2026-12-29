# @spinajs/orm-sqlite

For editing this package. Behaviour and API: [docs/orm-sqlite/README.md](../../docs/orm-sqlite/README.md). Rules for
statements, bindings and registrations of every SQL driver: [packages/orm-sql/CLAUDE.md](../orm-sql/CLAUDE.md).

About 55 packages run their tests on this driver in memory, so a change shows up in suites far from here.

## Test

From `packages/orm-sqlite`, no server needed: `npx mocha test/<file>.test.ts --grep "<name>" --bail`. Sibling packages
load from `lib/`. Other packages borrow this `.mocharc.json` to run one file, so do not add a `spec` glob to it.

`npm test` runs the files in four processes: every boot reads the table of every model that any file of its process
declares. `test/setup.ts`, loaded by `npm test` only, disposes each `Orm` a suite drops with `DI.clearCache()`.

## Invariants

- **Routing has one decision, `usesWriter()`.** `handleFor()` and the gate in `gatedStatement()` both follow it. A
  statement sent to the writer by any other way skips the gate and joins another caller's transaction.
- **The driver's own transaction statements use `runStatement()`.** `executeOnDb()` waits at the gate that `_begin()`
  closed, and never returns. `_begin()` opens the gate itself when it fails, because no `_dispose()` follows then.
- **`Db` is published only when the handle is ready**, after `PRAGMA foreign_keys`. A handle that failed to open is
  dropped, not closed: `sqlite3` never calls that close callback, and `connect()` would hang.
- **Every handle on `:memory:` or `''` is a database of its own.** There is no read pool there and `SQLITE_BUSY` is
  retried on the same handle, never by reopening. A feature that needs a second handle needs a path without one.
- **`ATTACH`, `TEMP` tables and pragmas exist on the writer only.** Code that depends on them reads in a transaction.
- **`lastID` is stale when a statement inserted nothing**, updated on conflict, or wrote a `WITHOUT ROWID` table.
  `rowidKeys()` reports no key rather than a wrong one; keep each of its conditions.
- **The kind of a constraint error comes from the message** (`mapSqliteError()`): `sqlite3` gives no extended code.
- **A table rebuild edits the stored `CREATE TABLE` text** (`rebuild.ts`), never a definition made from reflection,
  which has no `CHECK` or `COLLATE`. `PRAGMA foreign_keys` is ignored inside a transaction, so a rebuild of a
  referenced table runs in `Transactions.schemaChange()`.

## Where a change reaches further

- **The datetime text is compared as text.** `SQLITE_NOW_SQL`, `ago()` and the converter write the same fixed-width
  form; stored rows of applications have it too.
- **`tableInfo()` flags drive the core.** `AutoIncrement` (rowid alias only) decides which keys may be left out,
  `Unique` and `UniqueConstraints` choose the conflict target of an upsert. `rowidType` and `uniquePrimaryKey` in
  `sql-dialect.ts` make `packages/orm/src/manifest-model-source.ts` give the same answer without a database.
- **A class registered in `resolve()`** goes into the table of `docs/orm-sqlite/07-extending-the-driver.md`.
