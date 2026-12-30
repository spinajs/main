# @spinajs/configuration-db-source

For editing this package. Behaviour and API:
[docs/configuration-db-source/README.md](../../docs/configuration-db-source/README.md), one page per feature.

The source runs inside the boot, before the ORM exists, and the bootstrapper writes into a table administrators edit.
A mistake stops the boot of an application or overwrites a value somebody set.

## Test

From `packages/configuration-db-source`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- `configuration-source.mysql.test.ts` needs MySQL and is skipped without `SPINAJS_TEST_MYSQL_HOST`; its header has the
  variables. Run it after a change of the converter or of the Scope filter.
- `bootDb()` in `test/support/db.ts` gives an in-memory sqlite table, rows and a poll by hand. Call its `dispose()`: a
  cached Orm or `DbConfigWatcher` changes the next file.
- Options registered as `CONFIGURATION_PROPERTY` stay for the whole run. Give each file its own slug prefix.
- `whenSwept()` settles after the sweep. A registration after the sweep has nothing to await, so poll for its effect.

## Invariants

- **`source.ts` reads raw rows through a driver**, never through `DbConfig`: the Orm needs the configuration first. A
  driver it opened itself (`OwnsConnection`) must be closed on every path; no test covers that.
- **A failed connect, table check or select gives `{}`, never a throw**, so an application starts without its database.
- **A stored row must not stop the boot because it cannot be read or a schema refuses it.** Both
  are dropped and logged (`boot-refused-row.test.ts`). `violationsAdded` checks shared rows only: `Configuration` checks
  the branch rows itself. A row that `isReference` accepts is not checked: its value is loaded after the source ran, and
  a failure there does stop the boot. The poll and `syncConfigOption` skip such a row, also one of a branch or with
  the reference inside a `json` value, as only a load turns a reference into its value (`watched-references.test.ts`).
- **The source and the sweep must look at the same table**: `source.ts` `CheckTable` and `bootstrap.ts` `tableExists` do
  the same check. A change to one without the other reads one table and writes another.
- **Compare `Scope` in memory too**, with `wellScoped` for a list and `=== SHARED_SCOPE` for one row. MySQL compares
  without case and would answer `Shared`.
- **`Value`, `Default`, `Watch` and `Exposed` are written by the insert only.** `syncMetadata` must leave them alone,
  or a restart undoes an administrator (`keep-default-watch.test.ts`).
- **Every `DbConfig` query of the bootstrapper goes through `asSystem()`**, which runs it as `SYSTEM`. Without it the ORM
  guard refuses the query once a package such as `configuration-http` guards the table. It never waits for the
  authorization service (`db-source-access.test.ts` of `configuration-http` checks every phase of its boot).
- **Resolve `DbConfigWatcher` only after the Orm.** Dispose runs in reverse order, so the timer then ends before the
  connection closes. A poll takes `untilDisposed()` before its query and asks it before each write
  (`watcher-dispose.test.ts`).
- **`Scope` is `shared` or a branch name**; this package does not know what a branch stands for.

## Where a change reaches further

- **A new entry type** needs: the union in `types.ts`, a migration that widens the `Type` enum, both directions of
  `converter.ts`, `VALUE_SCHEMAS` in `packages/configuration-http/src/validation.ts`, and the tables of docs page 04.
- **`@spinajs/configuration-http`** uses `DbConfig`, `SHARED_SCOPE`, `resolveConfigFileValidator` and the stored text
  form, which it sends to clients. Run its tests after a change there.
- **The stored text is data in customer databases.** A changed format needs a reader for the old one.
- **`Connect`, `CheckTable`, `Load`, `Options` and `OwnsConnection`** are overridden by the subclasses of docs page 07.

## Old patterns

They break the rules of `using-di`. Do not copy or extend them: `resolveConfigFileValidator()` in `file.ts` and the
root `DI.*` calls in `source.ts` and `bootstrap.ts`.
`DbConfigSourceBotstrapper` does four jobs; new work gets a service of its own.
