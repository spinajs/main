# The runtime guard

`AccessGuardMiddleware` catches a multi-row select of an `@AccessResource` model that nobody authorized, and the update or delete a relation list's `sync()` builds on one. In the `test` env it throws, so CI fails; in `development` it warns once per call site; in production it is off.

It only reads the builder. It never adds a filter: a flagged query still runs unfiltered where the guard is off. Pair it with the ESLint rule of `@spinajs/eslint-plugin-authz`, which flags the same at edit time.

## How it works

1. `afterQueryCreation(query)` runs when a select builder of an `@AccessResource` model is created. In `warn` mode only, it records the call site: the first stack frame outside `di`, `util`, `orm`, any `orm-<name>` package, `authz` and `authz-orm` (their `src` or `lib` folders) that is not the `at async Promise.all (index N)` frame of `Promise.all()`, `allSettled()`, `any()` or `race()`.
2. `beforeQueryExecution(query)` lets a select through when any of these holds:
   - the builder is marked `.accessible(permission)` or `.unscoped(reason)`;
   - the current principal is `SYSTEM` (inside `authz().runAs(SYSTEM, reason, fn)`);
   - the request runs a route marked `@Unscoped(reason)` (authz-http stores the reason in the authz request storage);
   - the query is a single-object load (see below);
   - the query is one that a relation list's `sync()` or `update()` runs itself: the many-to-many select of existing links, the many-to-many check whether the key of a new member is stored, or the one-to-many check that a new member's key is not a row of another owner ([`query.Context.relationSync`](../orm/30-query-middlewares.md#statements-of-a-relation-lists-sync-and-update) is set on it). The rows never reach the caller.
   The guard trusts the member as it finds it: `Context` is a public property, so code that sets `relationSync` on a select by hand exempts that select without a log or an audit entry. The guard catches a forgotten mark; it is not a boundary against code that holds the query.
3. Otherwise `guardMode()` decides: `throw` raises `AuthzConfigError` (`a select of <Model> (@AccessResource '<type>') runs without .accessible(permission), .unscoped(reason) or runAs(SYSTEM)`), `warn` logs the same once per call site, `off` does nothing.
4. An update or delete is checked only when `query.Context.relationSync` is set on it: the one-to-many orphan delete (the soft-delete stamp for a `@SoftDelete` target) and the many-to-many orphan delete of junction rows. On an `@AccessResource` model it passes on the same marks, `SYSTEM` and route `@Unscoped`; there is no single-object exemption. Otherwise `throw` raises `AuthzConfigError` (`sync() of <Owner>.<relation> writes <Model> (@AccessResource '<type>') without .accessible(permission), .unscoped(reason) or runAs(SYSTEM)`) before the statement runs, inside the transaction of `sync()`, so nothing of that call is written, its inserts included. `warn` logs the same once per call site, `off` does nothing.

### A relation list's `sync()`

Mark the statements `sync()` builds through its callback, or run it as `SYSTEM`:

```ts
// nothing authorized, Comment is @AccessResource
await post.Comments.sync();
// test: AuthzConfigError   dev: warning   production: runs

// authorized: the callback marks every write statement sync() builds
await post.Comments.sync(function () {
  this.accessible('comment:delete');
});
// a row sync() must write that the caller may not touch: AccessDenied, the whole sync rolls back

// background job
await authz().runAs(SYSTEM, 'nightly import', () => post.Comments.sync());
```

`.accessible(permission)` in the `sync()` callback refuses instead of narrowing ([Access lists](01-access-lists.md#important-behaviour)).

### Single-object loads

A select whose where statements are exactly one primary-key equality is a single-object load: `where('id', 42)`, `get(42)`, `getOrFail(42)`, `findOrFail([42])`. The route's `@Access` or your `assert()` covers it, so the guard leaves it alone.

Inside a route whose `@Access` decision is conditional (its residual is not `TRUE`: a type-level rule, or `conditional: 'action'`), no check covered that row, so the guard flags a single-object load like any other select. Outside a request, where no decision is stored, single-object loads pass as before.

- The `IS NULL` filters the ORM adds for `@SoftDelete` and `@Archived` columns do not count, nor does the predicate `paginate()` and a keyset `stream()` page add past the cursor: a later page of `where('id', 42).paginate(...)` is a single-object load like its first page. A `whereNull('deleted_at')` the query writes itself is a statement of its own and makes it a list. The key a lazy `populate()` adds counts only when it is the primary-key equality (`note.Task.populate()` of a belongs-to). A has-many owner key and a belongs-to populate's callback group do not count: `project.Tasks.populate()` is a list, `project.Tasks.populate(function () { this.where('id', 't1') })` is a single-object load.
- `whereIn(pk, [one value])` counts as one equality; two values do not.
- A recursive query (`withRecursive()`, or a `@Recursive()` populate) is never a single-object load: its recursive part drops the key, so `Node.where('id', 'n1').withRecursive('parent_id', 'id')` reads the row and every descendant. Unmarked, it is flagged as `a recursive select of <Model>`, inside a route too; it passes with `.unscoped(reason)` (in a populate callback for a `@Recursive()` relation), `runAs(SYSTEM)` or a route's `@Unscoped`. The access marks are refused on it ([Access lists](01-access-lists.md#important-behaviour)).
- Any other statement, a second key, or an `OR` between two statements makes it a list.
- The ORM ANDs its `IS NULL` filters with the query's statements as one group, so an `orWhere()` on the key that is the only statement is one equality: `Task.query().orWhere('id', 42)` reads `deleted_at IS NULL AND archived_at IS NULL AND id = ?`, one row, and passes, also with `first()` or `selectCount()`. `Task.where('id', 42).orWhere('deleted_at', null)` reads `… AND ( id = ? OR deleted_at IS NULL )`, every live row: a list.
- On a composite primary key every key column needs its own equality, joined by `AND`: `Line.where('order_id', 'o1').where('id', 'l2')` is a single-object load, `Line.where('order_id', 'o1')` is a list (it reads every line of the order). `get([...])` and `findOrFail([[...]])` bind a composite key inside a nested group, which the guard does not look into, so they are lists too. Bind the whole key with top-level `where()` calls (`Line.where({ order_id: 'o1', id: 'l2' })` is the same two equalities), or read with `.accessible(permission)`. The authz domain boot refuses a registered `@AccessResource` class with a composite key (`AuthzConfigError`), and a class registered after the boot is refused with the same error by `.accessible()`, `.within()`, `.withAccess()`, `.withFields()` and `.unscoped()`. A subclass of a resource that adds a key column with `@Primary()` is refused at the boot and at its first use ([Declaring access resources](04-access-resources.md#important-behaviour)). The rule covers the queries that run before a domain booted, and a composite-key class registered after it.

## `guardMode()`

| Env (`process.env.APP_ENV` in the configuration) | Mode | Effect |
| --- | --- | --- |
| `test` | `'throw'` | `AuthzConfigError` |
| `dev`, or `development` named by an env source | `'warn'` | one warning per call site (`authz-orm` log) |
| `production`, `prod`, any other value, unset | `'off'` | nothing |

The env is normalized with `normalizeEnvironment()` from `@spinajs/configuration`. A `development` value that is only the configuration's fallback, named by no env source (the configuration's `Env`, the DI-registered `process.env`, `APP_ENV` or `NODE_ENV`), counts as unset. A forgotten env therefore never warns in production.

## Configuration

The guard has no `authz.orm` keys. It reads the app env; `authz.audit.unscoped` controls the audit entry of `.unscoped(reason)` ([Access lists](01-access-lists.md#builder-methods)).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `AccessGuardMiddleware` | `QueryMiddleware`, registered on import for the selects, updates and deletes of every model (a `forQueries()` condition); order 95. It decides by the resource registry when the query runs, so a model registered after its query was built is still judged. A builder without a model gets no guard, as before: the guard judges `query.Model` only | `AccessGuardMiddleware` | none | Not meant to be replaced. Pick its mode through the env. |
| `guardMode(config?)` | exported function | | | Read the mode the guard uses, for example in a test setup. |
| `GuardConfinement` | abstract class, every registration is asked (`Array.ofType`) | none | `TenantGuardConfinement` of `@spinajs/tenancy-orm/authz` | Register a subclass with `@Injectable(GuardConfinement)` when a query middleware ahead of the guard confines selects ([below](#a-middleware-that-confines-selects)). |

## Important behaviour

- **Selects, and the write statements of a relation's `sync()`.** Updates and deletes the application builds itself (`Task.update(...)`, `Task.destroy(...)`) are not guarded; mark them with `.accessible()` yourself.
- **Sub-queries are not guarded.** A query used inside `whereExist()` or `whereIn()` returns no rows to the caller; the guard does not flag it when it has no mark. A mark on it is applied ([Access lists](01-access-lists.md#sub-queries)).
- **Only `@AccessResource` models are guarded in a `sync()`.** A one-to-many target or a many-to-many junction model that is not an `@AccessResource` is never flagged; authorize the owner with `authz().assert()` before the call.
- **The inserts of a `sync()` are not covered.** Access lists filter rows that exist; the rows `sync()` inserts or upserts pass neither the guard nor `.accessible()`.
- **`.within()` and `.withAccess()` alone do not satisfy it.** `.within()` narrows and `.withAccess()` annotates; neither authorizes.
- **hasMany relations are selects too.** A hasMany `populate()` of an `@AccessResource` model builds its own select; call `.accessible()` in the populate callback. A belongsTo populate runs no select of its own, a many-to-many one selects through its junction table and a `@Recursive` one would filter its root rows only, so `.accessible()` in their callbacks throws `AuthzConfigError` ([Access lists](01-access-lists.md#important-behaviour)).
- **A many-to-many `populate()` inside a query is judged as a select of the target.** An `@AccessResource` declaration of the junction model is not judged there. The static populate (`Board.populate('tags', id)`) selects the junction model and is judged on it. When the links themselves are protected, query the junction model with `.accessible()`.
- **The select of existing links is not flagged.** A many-to-many `sync()` or `update()` reads its junction rows to tell existing links from missing ones; the guard lets that read through, so `update()` of a list with an `@AccessResource` junction model needs no mark.
- **The call site is taken only in `warn` mode.** In `throw` and `off` mode no stack is captured. For a select it is taken when the builder is created; for a `sync()` statement it is taken when the guard is about to warn, from the async stack, which holds the app's `async` function that awaited `sync()`.
- **Behind a queue of outermost transactions the app's line is lost.** SQLite runs one outermost transaction at a time through a queue whose `.then()` ends the async stack, so a `sync()` that opens its own transaction there has no app frame on it: the warning names `unknown call site` and comes once per owner and relation instead of once per line. With an unknown call site the warning is keyed by owner and relation, so a second unguarded call site of the same relation stays silent in `warn` mode; the `test` env still throws at every one. A `sync()` inside the app's own transaction (a savepoint), and drivers that run transactions concurrently, keep the app's line.
- **Plain models are ignored.** A select of a model without `@AccessResource` is never flagged.
- **Marks need their middleware.** The guard rejects a query of an `@AccessResource` model that carries `Context.authz` but not `AccessListMiddleware` with `AuthzConfigError`, in every mode: the marks would not be applied. Every builder of such a model holds the middleware and the mark methods refuse one that does not, so a builder gets into that state only when code writes `Context.authz` by hand on a builder made before `registerAccessResource()` registered its model. This check is the only one for it: an application that removes the guard removes it. A mark set from inside a query middleware's `beforeQueryExecution` on the query it is running (or on the statement around a sub-query) throws `InvalidOperation`: set marks before the query runs.

## Best practices

- Run the test suite with `APP_ENV=test`, so every unauthorized list fails a test.
- Prefer `.accessible()` over `.unscoped(reason)`; keep `.unscoped()` for admin exports and background jobs, with a reason an auditor understands.
- Add `@spinajs/eslint-plugin-authz` (rule `@spinajs/authz/require-accessible`) to catch the same calls before they run ([`@spinajs/eslint-plugin-authz`](../eslint-plugin-authz/README.md)).

## Patterns and antipatterns

```ts
// Don't: a list of tasks with no access decision; in the test env this throws AuthzConfigError
const tasks = await Task.where('status', 'open');

// Do: filter by the caller's access, or state why the list is unfiltered
const tasks = await Task.where('status', 'open').accessible('task:read');
const all = await Task.where('status', 'open').unscoped('nightly SLA report');
```

## Examples

### Run a nightly report over every task

```ts sample
import { SYSTEM, authz } from '@spinajs/authz';
import { AccessResource } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('task')
@Model('tasks')
export class Task extends ModelBase<Task> {
  @Primary()
  public id!: number;

  public status!: string;
}

export async function overdueReport() {
  // runAs is audited with its reason; the guard lets SYSTEM through
  return await authz().runAs(SYSTEM, 'nightly overdue report', async () => await Task.where('status', 'overdue'));
}
```

## A middleware that confines selects

A query middleware that runs before the guard (order below 95) and rewrites a select into
`(what the caller wrote) AND column = value` turns a load by key into a shape the guard does not accept. Register a
`GuardConfinement` that names the predicate it added; the guard then accepts exactly one group, not negated, holding
the key comparison joined by AND, followed by that predicate. The ORM's own scopes (soft delete, archive, a keyset
page) beside or inside the group do not count, as for a plain load by key.

```ts
@Injectable(GuardConfinement)
export class RegionConfinement extends GuardConfinement {
  public confinedTo(query: SelectQueryBuilder): Confinement | undefined {
    return query.Model === Shipment ? { column: 'region', value: currentRegion() } : undefined;
  }
}
```

`@spinajs/tenancy-orm/authz` registers one for the tenant column of tenant models.

## Related

- [Access lists](01-access-lists.md): `.accessible()` and `.unscoped()`.
- [Single-object checks](05-single-object-checks.md): what covers a primary-key load.
- [`@spinajs/eslint-plugin-authz`](../eslint-plugin-authz/README.md): the same rule at edit time.
- [`@spinajs/authz`](../authz/01-check-flow.md#concepts): `SYSTEM`, `UNATTENDED` and `runAs`.
