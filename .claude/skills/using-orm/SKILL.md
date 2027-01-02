---
name: using-orm
description: Use when a package ships models, migrations or relations, adds a model or query builder method, filters or observes queries and writes, uses transactions or scopes, writes raw SQL, or behaves differently per database engine.
---

# Using @spinajs/orm in another package

For editing `packages/orm`, `packages/orm-sql` or a driver, read the `CLAUDE.md` of `orm` and `orm-sql` instead.

1. Look for what already does the job: a builder method, or a feature package (`packages/*-orm`, `orm-history`).
2. Otherwise pick the row that fits and read that page before writing code.

| Need | Mechanism | Page in `docs/orm/` |
| --- | --- | --- |
| A method on every query builder | `SelectQueryExtension` and its siblings, state in `BuilderContext`; copy `packages/cache-orm/src/extension.ts` | `16-scopes-and-builder-extensions.md` |
| A method on marked models only | Decorator that calls `extendModel`; copy `packages/intl-orm/src/row.ts` | `02-models.md` |
| A list of the models that opted in | Descriptor field and a DI service that extends `DeclaredModels`; copy `packages/cache-orm/src/decorators.ts`, `cacheable-models.ts` | `02-models.md` |
| Keep the rows of a select | `@Cacheable`, `.cache()` of `@spinajs/cache-orm` | skill `using-cache` |
| Named conditions of one model, or a condition that two queries share | `_queryScopes` | `recipes/07-reuse-query-conditions.md` |
| Filter, rewrite or react to statements | `@Injectable(QueryMiddleware, { when: forQueries({ ... }) })` | `30-query-middlewares.md` |
| Run code when a row is saved | `ModelHook`, model hook decorators | `26-model-hooks.md` |
| Rows before and after a bulk write | `WriteObserver` | `25-write-capture.md` |
| Tables of the package | Migration in `src/migrations/`, exported from the package entry | `10-migrations.md` |
| SQL that differs per engine | `SqlExpressions`, `IdentifierQuoter` from `driver.Container`; a missing one goes on the driver | `17-sql-helpers.md` |
| Affected rows, batches, raw SQL | `rowsAffected`, `insert().values(rows)` (splits by itself), `sql` | `17-sql-helpers.md` |

Tests use an in-memory SQLite or PGlite connection: `docs/testing-orm/01-test-databases.md`.

## Rules

- Models and migrations register by import, before the Orm resolves. Export both from the package entry; a model
  imported later stays unregistered and its static methods throw.
- A file of a CLI command imports no model at the top: every `spinajs` run loads all command files, and `migrate-up` then
  asks for the table of each registered model. Import the model where the command uses it.
- The timestamped class name of a migration is its identity: never rename a released one. `up()` uses only the driver it
  gets. Rows that need a model go to `data()`, which can run again and must be repeatable.
- Request data goes to `new Model(data)`, `fill()` or `update()`, never to `hydrate()`, which accepts guarded columns.
- Dates, booleans, JSON in a text column and 64-bit numbers get their decorator on the model: `@DateTime`, `@Bool`,
  `@Json`, `@Int64`. The first two take `{ nullable: true }`. A native JSON column needs no `@Json`, and `@CreatedAt` and
  its siblings need no `@DateTime`. No converter and no cast helper in the code that reads the rows.
- One conditional statement and its affected rows decide about a limit or a single use. A read before it may only refuse
  early: two requests can both pass it.
- `afterQueryCreation` sees no table, conditions or values. Add filters in `beforeQueryExecution`, and
  in `onJoin` for joined tables. Register such a middleware with the table of the model,
  `when: forQueries({ tables: ['invoice'] })`: a many-to-many `populate()` inside a query selects from the junction table
  while its model is the target. First put the conditions of the caller in one group (`groupWhere()` on a select), or
  an `orWhere()` among them escapes the filter.
- A subclass of a marked model inherits a copy of the descriptor. Store the declaring class in your field when only that
  class counts.
- After a multi-row insert the models can lack their keys: MSSQL never reports them. Do not tell an insert from an
  update by the affected rows of an upsert: MySQL counts an updated row as 2.
- Inside a transaction, await everything in the callback and send messages from `afterCommit()`. Nested transactions may
  run in `Promise.all`, but must not wait for other work of the outer one.
- A datetime column where NULL has a meaning ("never expires") gets `@DateTime({ nullable: true, unreadable: 'invalid' })`.
  Without it a stored value that is no date reads as `null` too.
- Scopes are missing on queries inside `populate()` and join callbacks; repeat the condition there.
