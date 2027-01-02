# Access lists on query builders

`.accessible(permission)` limits an ORM query to the rows the current principal may act on. `.within(refs)` narrows it to a part of the resource tree, and `.withAccess(permissions)` adds a `$access` map to every row. All three turn into where conditions of the query builder when the query runs; no SQL text is written by hand.

Use them on every multi-row select, update or delete of an `@AccessResource` model. Single objects are checked with `authz().assert()` instead ([Single-object checks](05-single-object-checks.md)).

## How it works

1. `Task.where(...).accessible('task:read')` (and `.within()`, `.withAccess()`, `.withFields()`, `.unscoped()`) writes the mark to `query.Context.authz`; `AccessListMiddleware`, which every builder of an `@AccessResource` model holds, applies it when the query runs. A mark set while the query (or the statement around a sub-query) runs its before hooks throws `InvalidOperation`: the list has read the marks then. The method throws `AuthzConfigError` when the model is not an `@AccessResource` model, when the model has a composite primary key (a class registered after the domain boot, which the boot check never saw), when the permission is not a permission name, or when `.accessible()` and `.unscoped()` meet on one builder.
2. On `await`, `AccessListMiddleware.beforeQueryExecution(query)` (a `QueryMiddleware`, order 100, so after the tenant filter and the runtime guard) reads the marks. It picks the domain from `authz.orm.domain` and the principal from `currentPrincipal()`. A `.unscoped(reason)` query writes an `unscoped` audit entry and gets no filter.
3. `planRow(query, entry)` builds the `PlanRow` the plan terms compile against: the row's type, its id column cast to text, its `owner`, `self` and `@Relation` columns, the ancestor table, the database's `now()` and `from()` for sub-queries on the query's connection.
4. For `.accessible()`, `AuthzService.accessPlan(principal, permission, type, env)` returns the plan, and `planFilter(plan, row)` turns it into one of three answers:
   - `none`: `AccessDenied` with the plan's deny reason, or `where(false)` with `{ onNone: 'empty' }`;
   - `all`: no condition;
   - `where`: a function that adds `(permit OR …) AND NOT (deny OR …) AND within` to a where group. Each term goes through the `PlanTermCompiler` registered for its `op` ([Plan term compilers](02-plan-term-compilers.md)).
5. Each `.within(refs)` call becomes `applyWithin(where, refs, row)`: the row is one of the refs, or a correlated `whereExist()` over `authz_resource_ancestor` finds one of them above it.
6. For `.withAccess()` on a select, the middleware compiles one condition per permission, each in a where group not yet attached to the query (`none` is `where(false)`, `all` is `where(true)`).
7. `restrict(query, apply)` first builds every filter in a detached `WhereBuilder`. Only when all of them compiled does it move the caller's where statements into one group and append the filter groups after it; HAVING statements stay last.
8. `.withAccess()` then adds each condition with `selectCondition('__authz_access_<i>', …)` (and `select('*')` when the query has no column list). `AccessFieldMiddleware` reads each column as a boolean, moves it into `row.$access[permission]` and drops the raw column.
9. A query that is used as a sub-query (`whereExist()`, `whereNotExists()`, `whereIn()`, `whereNotIn()`) is not a statement, but the ORM runs `beforeQueryExecution` for it when the statement around it executes. `AccessListMiddleware` then reads the sub-query's own marks and writes the same `.accessible()` and `.within()` filters into it, for the principal the statement runs as: the sub-query's conditions become one group, and the filter groups follow it.

```mermaid
sequenceDiagram
  participant App
  participant Builder as SelectQueryBuilder
  participant MW as AccessListMiddleware
  participant Service as AuthzService
  participant Compiler as PlanTermCompiler
  participant DB as Database
  App->>Builder: Task.where('status', 'open').accessible('task:read')
  App->>Builder: await
  Builder->>MW: beforeQueryExecution(query)
  MW->>Service: accessPlan(principal, 'task:read', 'task', env)
  Service-->>MW: { kind: 'filter', permit, deny, within }
  MW->>Compiler: apply(args, where, row) per term, in a detached group
  MW->>Builder: restrict(): (caller's where) AND (filters)
  Builder->>DB: SELECT ... WHERE (...) AND (...)
  DB-->>App: Task[]
```

## Builder methods

| Method | Builders | Effect |
| --- | --- | --- |
| `.accessible(permission, { env?, onNone? })` | select, update, delete | Rows the plan of `permission` allows. One permission per query. `onNone`: `'deny'` (default) throws `AccessDenied` on a `none` plan, `'empty'` matches no row. `env` passes request facts to the models (ABAC). A query has one `env`: the last call that gives one sets it for `.accessible()`, `.withAccess()` and `.withFields()` alike. |
| `.within(ref \| refs)` | select, update, delete | Rows that are one of the refs or lie below one. The refs of one call are OR-ed; chained calls are AND-ed. Narrows only: it authorizes nothing. |
| `.withAccess(permissions, { env? })` | select | One boolean per permission on every row, under `authz.orm.accessField` (default `$access`). Each permission needs `list: true`. |
| `.withFields(permission, { env? })` | select | Gives every row the fields `permission` lets the principal read (`rowFieldsOf(row)`), which `redact()` then keeps. Rows matching the same plan atoms form one group and get one decision of one batched `checkAll()`; `.accessible(permission)` does the same under a `fields: 'filter-rows'` request. A group denied with `model_error` (the engine could not decide: an adapter or row-load failure, or an indeterminate model vote such as a model that throws or times out, a `scope.<type>.*` attribute that resolves missing, a rebac depth cut) fails the whole list with an `Error` naming the type, the permission and the number of faulted groups; a field plan that faulted fails it too, so a fault never comes back as rows without fields. `stream()` fails at the batch that holds such a group, after the earlier batches were yielded with their field sets. |
| `.unscoped(reason)` | select, update, delete | No filter; writes an `unscoped` audit entry (`authz.audit.unscoped`). Excludes `.accessible()`. |

`.within()` refs:

| Ref | Matches |
| --- | --- |
| `{ type: 'team', id: '42' }` | the row itself when the row is `team:42`, or any row with `team:42` among its ancestors |
| `{ type: 'team' }` | any row with a `team` ancestor |
| `{ type: '<the row's own type>' }` or `GLOBAL` | every row |
| `[]` | no row |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authz.permissions.<name>.list` | `boolean` | `false` | | The permission has an access plan. `.accessible()` and `.withAccess()` need it. In a child domain: `authz.domains.<name>.permissions`. |
| `authz.orm.domain` | `string` | `'root'` | a domain name | The domain whose service plans the lists. |
| `authz.orm.accessField` | `string` | `'$access'` | non-empty string | The row key `.withAccess()` writes. |

```ts
export default {
  authz: {
    permissions: { 'task:read': { list: true }, 'task:update': { list: true }, 'task:delete': { list: true } },
    orm: { domain: 'root', accessField: '$access' },
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `AccessListMiddleware` | `QueryMiddleware`, registered when `@spinajs/authz-orm` is imported with a `forQueries()` condition on the resource registry, so only a builder of an `@AccessResource` model or a subclass of one holds it; order 100 | `AccessListMiddleware` | none | Not meant to be replaced; extend lists with a plan term compiler. A subclass registered with `@Injectable(QueryMiddleware)` has no `when` and is listed for every query. |
| `AccessGuardMiddleware` | `QueryMiddleware`, registered on import for the selects, updates and deletes of every model; it judges the resource registry when the query runs; order 95 | `AccessGuardMiddleware` | none | Not meant to be replaced; `guardMode()` picks throw, warn or off from the env. |
| Plan term compilers | `PlanTermCompiler`, resolved as `Array.ofType(PlanTermCompiler)` from the DI root | `RelationOwnerTerm`, `RelationSelfTerm`, `RelationColumnTerm` | authz-rbac's `RbacAssignmentTerm` | Register one per op: [Plan term compilers](02-plan-term-compilers.md). |
| `restrict(query, apply)` | exported function | | | Use it in a query middleware of your own that must AND a condition with the caller's where. |
| `planFilter(plan, row, compilers?)`, `applyWithin(where, refs, row)`, `planRow(query, entry)` | exported functions | | | Build the same conditions outside `AccessListMiddleware`. |

`restrict()` keeps the caller's where in one group, so a top-level `OR` of the caller cannot escape the filter:

```ts
import { restrict } from '@spinajs/authz-orm';

// inside a QueryMiddleware's beforeQueryExecution(query)
restrict(query, (where) => {
  where.where('archived', false);
});
```

`apply` runs on a detached group before the query changes. When it throws, the query stays as the caller wrote it.

## Important behaviour

- **No permit at all is a 403.** A `none` plan throws `AccessDenied` (H16), never an empty list, unless the call says `{ onNone: 'empty' }`. A permission without `list: true` throws `AuthzConfigError`.
- **In a `sync()` callback, `.accessible()` refuses instead of narrowing.** A narrowed orphan delete would leave rows behind without a sign. On the update or delete a relation list's `sync()` builds itself ([The runtime guard](07-runtime-guard.md#a-relation-lists-sync)):
  - a plan that allows every row runs the statement as it is, with no extra statement;
  - a `none` plan is `AccessDenied` before the statement runs, with `{ onNone: 'empty' }` too, and also when there is no orphan;
  - a plan that narrows runs the statement with the plan's filter, then one locking read of at most one key (`FOR SHARE`; `LOCK IN SHARE MODE` on MySQL), as `SYSTEM` in the statement's transaction on the primary, of the rows the statement's own conditions still reach. It must find none: the delete removed its rows, and the soft-delete stamp's `whereNull(<deleted_at>)` no longer matches the rows it stamped. A row still reached was kept by the filter, or was changed or inserted by another transaction before the read. A row the plan allows that another transaction commits into the statement's conditions after the write capture's key select is one too: the capture confines the delete to the keys it read, so the row is left and the `sync()` is refused. Then `AccessDenied` (`Access denied: <permission> on <type> (no_access)`) rejects `sync()`, and its transaction rolls back the statement and the inserts of the same call. The owner, the relation, the model and the number of rows left (read again, with the same lock, only on this path) go to the `authz-orm` log at warn level, not into the message, which can reach a 403 body;
  - `.within()` there is part of the filter and checked the same way. When the plan added no filter (it allows every row, or there is no `.accessible()`), rows left behind are the application's own `.within()`: `AuthzConfigError` (`authz-orm: .within() left <Model> rows behind in sync() of <Owner>.<relation>; a sync() is never partial`);
  - `.unscoped(reason)` runs the statement unfiltered and writes its `unscoped` audit entry.
  - The check has exactly the statement's conditions: a condition a query middleware adds to selects at creation is not on it. A row another transaction commits after the check is not seen.
  - The check reads in the database the statement names. A callback that points the statement at another database (`if (this instanceof DeleteQueryBuilder) this.database(name)`) is checked there, not in the model's own database.
  - The check is a locking read, so on MySQL it sees rows committed after the transaction's snapshot. Under REPEATABLE READ (the MySQL default) the snapshot is fixed by the transaction's first plain read, and that read can come before the `sync()`'s own statements lock anything. A many-to-many `sync()` makes that read itself: it selects the existing junction rows first, without a lock. Any `sync()` inside an application transaction may come after a read of the application's. A row the plan denies that another transaction commits after that read is kept back by the filter. A plain read of the snapshot would miss it and the `sync()` would resolve; the locking read finds it and the `sync()` is refused. A one-to-many `sync()` on its own makes no plain read before its first lock (the write capture's `FOR UPDATE` key read, or the soft-delete stamp), unless the list holds a new member that carries a key (the check for another owner's row) or a write observer reads for the upsert of a member (the ancestor table of a resource with parents, history, audit): those reads are not locked ([Write capture](../orm/25-write-capture.md)) and fix the snapshot like any plain read. From the first lock on, another transaction's insert for the owner waits.
  - What the check locks, measured on MySQL 8.4 (InnoDB) under REPEATABLE READ: nothing of its own. The orphan statement, and before a delete the write capture's `FOR UPDATE` key read, already hold exclusive locks on the same rows until the transaction ends. With an index on the foreign key, those locks cover the owner's index entries, the gap before them, and the next entry with the gap up to it. An insert for the same owner, or one whose key falls in those gaps, waits until the `sync()` transaction ends. Without that index, every row and gap of the table is locked. Two concurrent `sync()` calls of one owner run one after the other, without a deadlock. Under READ COMMITTED InnoDB takes no gap locks, so these gap figures do not apply there.
  - On PostgreSQL, `FOR SHARE` needs UPDATE privilege on the table. A checked `sync()` needs it already: before a delete of an `@AccessResource` model the write capture's key read is `FOR UPDATE`, and the soft-delete stamp is an UPDATE.
  - Not covered: PostgreSQL under REPEATABLE READ or SERIALIZABLE, where a locking read still returns only the snapshot. There a denied row committed after the transaction's first read is left and the `sync()` resolves, also for a many-to-many `sync()` run on its own, and for a one-to-many `sync()` with a new member that carries a key. READ COMMITTED, the PostgreSQL default, refuses it. On MSSQL the check reads `WITH (REPEATABLEREAD, ROWLOCK)`.
  - Write observers see the statement before the check runs; what they record in its transaction rolls back with a refusal.
  - A sub-query attached in the callback (`this.whereIn(column, query)`) must not carry `.accessible()` or `.within()`: it would narrow the statement without the check, so it throws `AuthzConfigError`. Mark the statement itself.
- **The query changes all at once or not at all.** Every condition, the `.withAccess()` ones included, is compiled in a detached group first. A compiler that throws `AuthzConfigError` leaves the builder as the caller wrote it.
- **A term must add a condition.** A compiler that adds nothing, or only empty nested groups, fails the query with `AuthzConfigError`: such a group compiles to no condition and would keep every row. `WhereBuilder.hasCondition()` looks through nested groups.
- **Deny terms are negated with `whereNot()`.** The deny group compiles to `NOT ( … )`. A `NULL` inside it makes the negation `NULL`, which keeps no row.
- **`.within()` is a correlated sub-query.** It is `whereExist()` on `authz_resource_ancestor` with `resource_id` bound to `outer(row.id)`, plus an `IN` on the row's own id for refs of its own type. The table is the one `AncestorRecord` writes, on the authz connection. Every table a plan term reads through `PlanRow.from()` (this one, the RBAC assignments) is an authz table: when the query runs on another connection of the same server (`driver.sharesServerWith()`: same `SharedServer`, same driver), the sub-query names the authz connection's database (`` `authz_db`.`authz_resource_ancestor` ``). A query on a connection of another server reads the tables in its own database. PostgreSQL schemas (`Options.Schema`) are not followed: two connections to one PostgreSQL database read the table their `search_path` finds.
- **`.withAccess()` reads booleans.** Each column is `CASE WHEN … THEN 1 ELSE 0 END`; the builder reads it as `true` or `false`, and only `true` grants. `$access` equals what `POST /user/access/checks` answers for that row.
- **Expiry uses the database's clock.** List terms compare `expires_at` with `row.now()`, the database's current instant. Checks use `AuthzClock`. Where the two clocks differ, a row whose assignment expires within the skew can be listed while a check of it denies, or the reverse. Keep the database and application hosts on one time source.
- **Long subject lists are one parameter.** An RBAC term names every subject key of the principal; PostgreSQL, SQLite and MSSQL bind a long `whereIn` list as one parameter ([Filtering in `@spinajs/orm`](../orm/28-filtering.md)).
- **The runtime guard names the app's line.** In `development`, `AccessGuardMiddleware` warns once per call site about a multi-row select without `.accessible()`, `.unscoped()` or `runAs(SYSTEM)`. The call site is the first stack frame outside `di`, `util`, `orm`, any `orm-<name>` package, `authz` and `authz-orm` (their `src` or `lib` folders). An app folder with one of those names followed by `src` or `lib` counts as internal too ([The runtime guard](07-runtime-guard.md)).
- **A route's `@Unscoped(reason)` covers its selects.** authz-http stores the reason for the request; the guard lets every select of that request through. `.unscoped(reason)` on one builder is the per-query form.
- **Relations and sub-queries are filtered only where you mark them.** `populate()`, joins and sub-queries get no filter by themselves; a mark on a sub-query filters that sub-query ([Sub-queries](#sub-queries)). Authorize the aggregate root; a child type that is its own resource calls `.accessible()` inside the populate callback, whose `this` is the relation's query (see the example below). Without `{ onNone: 'empty' }` there, a caller who may read the parent but no child gets `AccessDenied`, which fails the whole load.
- **A belongsTo, many-to-many or recursive relation does not filter in a populate callback.** A belongsTo query is merged into the parent query, a many-to-many relation runs its junction query instead, and the recursive part of a `@Recursive` relation's query is built without the where, so its descendants would not be filtered. `.accessible()`, `.within()`, `.withAccess()` and `.withFields()` in such a callback throw `AuthzConfigError` naming the relation; on a hasMany relation they filter. A many-to-many list's own `populate(cb)` (`campaign.tags.populate(...)`) throws too, and names the junction model's belongsTo to the target, because the list loads through its junction model. In a join callback (`leftJoin(relation, on, queryCallback)`) the marks throw as well: the join query is merged into the parent. Filter the parent query instead, populate through a hasMany relation, or load the related rows with their own `.accessible()` query.
- **A clone keeps the marks.** `SelectQueryBuilder.clone()` copies `.accessible()`, `.within()`, `.withAccess()`, `.withFields()` and `.unscoped()` to the copy, and to the copies of its sub-queries. The marks are `query.Context.authz`, which the ORM copies with the builder. Every execution plans again, for the principal it runs as.
- **A recursive query is refused.** `.accessible()`, `.within()`, `.withAccess()` and `.withFields()` on a select that calls `withRecursive()` throw `AuthzConfigError`, at the call or, if the mark came first, when the query runs and before any SQL is sent: the recursive part of the query is built without the where, so the rows the walk adds would not be filtered. `.unscoped(reason)` is allowed. Read the tree with `.unscoped(reason)` or as `SYSTEM` and filter it in the application, or walk it level by level with marked queries (`Node.query().whereIn('parent_id', ids).accessible('node:read')`).
- **One permission per query.** A second `.accessible()` with another permission throws `AuthzConfigError`; the same permission again is a no-op.
- **A query without an access list takes no mark.** A builder holds the query middlewares registered for its model when it is made. A model that `registerAccessResource()` registers later has no access list on the builders made before (nor on their clones), and neither has any builder when `AccessListMiddleware` is not registered or was replaced by a class that does not extend it. A mark on such a builder throws `AuthzConfigError` (`… the query holds no AccessListMiddleware to apply the mark (it was built before Job was registered as an @AccessResource, or the middleware is not registered) …`) instead of being dropped; build the query again.

## Sub-queries

A select used inside another statement is compiled into that statement's SQL, and the ORM runs its query middlewares when the statement executes ([Sub-queries](../orm/30-query-middlewares.md#sub-queries)). A mark on it acts there:

- **A mark on a sub-query filters the sub-query.** `.accessible()`, `.within()` and `.unscoped()` on a query passed to `whereExist()`, `whereNotExists()`, `whereIn()` or `whereNotIn()`, or set inside a belongsTo or hasMany `whereExist(relation, callback)` callback, act on that sub-query when the outer statement runs, on selects, updates and deletes. A `none` plan there is `AccessDenied` for the whole statement unless the mark says `{ onNone: 'empty' }`, which makes the sub-query match no row. `.unscoped(reason)` on a sub-query is audited.
- **`.withAccess()` and `.withFields()` belong on the query that returns rows.** On a sub-query they throw `AuthzConfigError`. A route's `fields: 'filter-rows'` adds nothing to a sub-query. An aggregate select such as `selectCount()` keeps the filter of `.accessible()` and gets no per-row column: its rows have no `$access`, and a hydrated one has an empty field set. Grouped by the primary key, each row is still one resource and keeps both.
- **A recursive sub-query cannot be marked.** `.accessible()` or `.within()` on a sub-query with `withRecursive()` throws `AuthzConfigError` when the statement runs: the recursive part of the CTE is built without the where, so the mark would filter the start rows only. Filter the rows the walk found with their own `.accessible()` query.
- **A sub-query made inside a `Lazy` callback cannot be filtered.** It exists only while the SQL is built; the ORM rejects a statement that executes with one (`InvalidOperation`). In a many-to-many `whereExist(relation, callback)` the callback filters a joined table, not a sub-query: marks are not available there.
- **In TypeScript, mark a query you pass in.** The callback of `whereExist(relation, callback)` is typed as a where builder, which has no `.accessible()`. `whereIn(column, Model.query().accessible(...).select(key))` and `whereExist(query)` type-check.

Not seen: SQL text (`RawQuery`, raw joins), a select compiled into a schema statement (a view body, a table-clone filter, an event action: a mark there is refused when it compiles), and a statement sent with `driver.execute(builder)` or `executeStream(builder)`, which run no query middleware.

### List the invoices of customers the caller may read

```ts sample
import { AccessResource } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('customer')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public id!: number;

  public country!: string;
}

@AccessResource('invoice')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public id!: number;

  public customer_id!: number;
}

/** Invoices the caller may read, of Polish customers the caller may read. */
export async function invoicesOfReadableCustomers(): Promise<Invoice[]> {
  const customers = Customer.query().accessible('customer:read').where('country', 'PL').select('id');
  return await Invoice.query().accessible('invoice:read').whereIn('customer_id', customers);
}
```

Both filters end up in one statement: the plan of `invoice:read` on the invoices, the plan of `customer:read` inside the
`IN ( SELECT ... )`.

## What a filtered statement records

After it filters a builder, the list middleware writes `query.Context.principalReads.authz` on that builder: what a
result cache needs to keep its rows per principal.

```ts
const query = Task.query().accessible('task:read');
await query;
query.Context.principalReads?.authz;
// { kind: 'read', key: <the plan's key>, tags: <decision tags of the domain lineage>, ttlMs: 60000, statements: [<the filter>] }
```

| The statement | `principalReads.authz` |
|---|---|
| `.accessible(p)` whose plan may be kept, every term with `cacheTags`, `@spinajs/authz-cache` installed and every domain of the lineage on `MessageBusChangeBus` | `kind: 'read'`: the plan's key, its tags and its terms' tags rendered by `AuthzCacheTags`, the plan's TTL cut at `validUntil` |
| a plan no model lets be kept (ABAC, a caveat, `fresh`, `SYSTEM`, a failed model), an expired plan, a route with `fields: 'filter-rows'` | `kind: 'uncached'` |
| no `@spinajs/authz-cache`, or a domain of the lineage on another `ChangeBus` | `kind: 'uncached'`, naming the reason; nothing is logged, a result cache that was asked to keep the rows reports it |
| `.withAccess()`, `.withFields()`, `{ env }`, `.within()` alone, a term without `cacheTags` | `kind: 'refused'`, naming the reason |

A sub-query keeps its own record; a statement that embeds it is scoped to the principal by the ORM
(`principalScopes`). A cache that keeps such rows per principal must combine the two records itself;
`@spinajs/cache-orm` does not, it refuses the statement.

## Best practices

- Pass `{ onNone: 'empty' }` only where "no access" is a normal answer, such as a child list inside `populate()`.
- Use `.within()` for "the tasks of this team" and keep `.accessible()` next to it: `.within()` alone authorizes nothing.
- Ask for every per-row permission in one `.withAccess([...])` call; each permission adds one column to the same query.

## Patterns and antipatterns

```ts
// Don't: .within() narrows, it does not authorize; the guard throws in the test env
const tasks = await Task.query().within({ type: 'team', id: teamId });

// Do
const tasks = await Task.query().within({ type: 'team', id: teamId }).accessible('task:read');
```

## Examples

### List the open tasks of a team, with edit and delete flags

```ts sample
import { AccessResource, Owner, Parent } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('task')
@Model('tasks')
export class Task extends ModelBase<Task> {
  @Primary()
  public id!: number;

  @Parent('team')
  public team_id!: number;

  @Owner()
  public owner_id!: string;

  public status!: string;
}

export async function openTeamTasks(teamId: string) {
  // rows[i].$access = { 'task:update': boolean, 'task:delete': boolean }
  return await Task.where('status', 'open').within({ type: 'team', id: teamId }).accessible('task:read').withAccess(['task:update', 'task:delete']);
}
```

### Archive the done tasks the caller may update

```ts sample
import { AccessResource } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('task')
@Model('tasks')
export class Task extends ModelBase<Task> {
  @Primary()
  public id!: number;

  public done!: boolean;

  public archived!: boolean;
}

export async function archiveDone() {
  return await Task.update({ archived: true }).where('done', true).accessible('task:update');
}
```

### Load a project with the tasks the caller may read

```ts
const project = await Project.where('id', id)
  .populate('tasks', function () {
    this.accessible('task:read', { onNone: 'empty' });
  })
  .firstOrFail();
await authz().assert(currentPrincipal(), 'project:read', project);
```

The project select is a single primary-key load, so the guard leaves it alone and the `assert()` covers it. The `tasks` relation query gets its own filter; a caller with no `task:read` at all gets an empty `tasks` list.

## Related

- [Plan term compilers](02-plan-term-compilers.md): how each plan term becomes a condition.
- [Declaring access resources](04-access-resources.md): which models accept `.accessible()`.
- [Single-object checks](05-single-object-checks.md): the check side of the same permissions.
- [The ancestor table](06-ancestor-table.md): the table `.within()` and the RBAC term read.
- [The runtime guard](07-runtime-guard.md): what flags a select without `.accessible()`.
- [`@spinajs/authz`](../authz/01-check-flow.md#concepts): access plans, `list: true` and boot rule 12.
- [Filtering in `@spinajs/orm`](../orm/28-filtering.md): `whereNot()`, `whereExist()` and `outer()`; `selectCondition()` is in the [query builder](../orm/05-query-builder.md#columns-and-aggregates).