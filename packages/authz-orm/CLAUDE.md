# @spinajs/authz-orm

For editing this package. Behaviour and API: [docs/authz-orm/README.md](../../docs/authz-orm/README.md).
A missed link in `authz_resource_ancestor` or a filter that is not ANDed shows rows to the wrong user, without an error.

## Test

From `packages/authz-orm`, one file or one test:
`npx mocha --no-config --extension ts --node-option experimental-specifier-resolution=node --node-option
loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- `TestDb.open()` (`test/support/db.ts`) gives SQLite in memory. Postgres (15432) and MySQL (13306) cases skip when the
  server is down, so a green run may have tested SQLite only: read the pending count.
- The resource registry outlives a test. `db.clear()` forgets what `db.define()` made; a class registered by hand
  needs `unregisterResource()`.
- `test/cli/discovery.test.ts` runs the compiled `lib/`: build this package first.

## Invariants

- **A move or a delete commits together with its ancestor and changelog rows**, on the connection `authz` names.
  `prepare()` refuses the write when that cannot be. Bus and forget of other backends go through `afterCommit()`.
- **Refuse, never skip, what cannot be kept right**: a delete of rows without a readable key (the next row with that id
  would get the grants), and a rewrite that drops links to a parent type this process does not declare.
- **Lock order: resource table, lock rows, ancestor table**, in updates, deletes and the rebuild. Another order
  deadlocks. An insert takes its lock rows first (`lockSupplied()`), before the capture opens the MySQL snapshot. On
  MySQL no plain read may come before the lock waits: it fixes a snapshot that misses what the wait was for.
- **The observer and `authz:ancestors-rebuild` write the same rows.** Change the closure for both.
- **Filters are ANDed groups beside one group of the caller's conditions** (`restrict()`), and every condition is
  compiled before the query changes. Otherwise a caller's `orWhere` reaches past the plan.
- **A plan term that matches no row adds `where(false)`.** A term without a condition would keep every row.
- **A mark that cannot filter throws**, on a merged or recursive query and once the before hooks run. A new mark method
  also adds `AUTHZ_SOURCE` to `principalScopes`, or a result cache shares one user's rows.
- **`idLookup()` before binding a resource id.** An id the column cannot hold is a missing row, not a failed query.
- **`AuthzRlsSessionSettings` answers `undefined` for its own queries**, or they ask for the settings again, forever.
- **Audit and decision log never reject, and run as SYSTEM.** Cut every text to its column with `fit()`.
- **A decision log row is read by id through `decisionLogRow()`**: it marks the tenant for packages that confine reads.
- **`compileDomainPolicy()` is the only producer of policy hashes.** It sorts the fragments, because the CLI and the
  app register them in different order; another order changes the stored hashes.
- **A command file imports nothing that declares a model**; its records come from `records()`. Every CLI run loads all
  command files, and `migrate-up` then checks a table for each registered model. The command is the first export.
- **`plan/index.ts` has no runtime import; `entries.ts` registers nothing.** Other packages load them to avoid the
  adapter and the migrations.
- **`index.ts` imports `AncestorObserver` before `ColumnChangeObserver`.** Observers run in registration order.

## Where a change reaches further

- A new `@AccessResource` option: the allowed keys and the `key` JSON in `normalize()`, `buildEntry()`, and
  `registrationKey()` in `packages/compiler/src/extractors/access-resources.ts`, which copies that key.
- `src/api.ts` is frozen: ask first, then `npm run build` and `node scripts/api-snapshot.mjs --update` from the root.
- A column of the decision log: a new migration, the model, `rowOf()`, `recordOf()` and `authz-replay`.
- `plan/index.ts`: authz-rbac and authz-rebac implement it. A term without `applyRls` cannot be in a policy.
- `ParentEntry`, `registerParentSource()`, `entryOf()`, `classesOf()` and `forgetsInDeleteTransaction()`: `tenancy-orm`
  (`src/authz/`) builds on them. `teams`, `authz-queue` and `configuration-http` register access resources.

## Old patterns

They are being replaced. Do not copy or extend them; `using-di`, `using-configuration`, `using-log` and `using-orm` have
the rules:

- `ormLog()`, and the `warnOnce` in `changelog/policy-source.ts`: use a `@Logger` property and its `warnOnce()`.
  `@spinajs/log-common` may be added to the dependencies.
- `accessField()`, `requireHistory()` and other readers of one configuration value: use `@Config` in the class.
- State of the module: the maps of `registry.ts`, the `columnHook` flag in `changelog/db-changelog.ts`. A list of marked
  models uses `DeclaredModels` (`using-orm`); whether `ColumnChangeObserver` is registered, the container knows.
- Functions that look services up: `host.ts`, `planTermCompilers()`, `rlsPlanSources()`, `compileDomainPolicy()`. Inject.
- The casts to `_statements` (`lists/middleware.ts`) and `executeOnDb` (the migration `rls/generate.ts` writes): use the
  public `Statements` and `connection.schema().raw(sql)`.
- The driver names in `ancestors/rebuild-lock.ts`: what an engine does differently belongs on its `OrmDriver`.
- `defineProperty` in `lists/access-field.ts`: state of a row is a typed property.
- `HorizonRecord` names half of its key: put `@Primary()` on every key column, as `RuleSubjectRecord` of `authz-rbac`.
- `principalReads` and the `cacheTags` of plan terms: nothing reads them any more, so give a new term none.
  `principalScopes` stays: with it `cache-orm` refuses to keep a filtered list (skill `using-cache`).

## Stays as it is

- Migrations that ran are never edited, also not to remove their dialect SQL.
- The functions of `ancestors/lock.ts`: they work on the locks of one write.
- `DbScopeAttributeStore` finds its change log itself: applications build it with `new`.
- The mark on `globalThis` in `once.ts`: it refuses a second installed copy, which DI cannot see.
