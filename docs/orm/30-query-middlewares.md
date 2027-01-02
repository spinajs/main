# Query middlewares

A query middleware runs your code around the statements that query builders send, and nothing has to be called where the query is written. Use it for a rule a caller must not forget, such as a tenant filter, access control or an audit. You write a class that extends `QueryMiddleware` and register it in DI.

## Query middleware hooks

| Member | Called | Use it to |
| --- | --- | --- |
| `order?` | | Position in the pipeline. Default `0`; lower runs first; ties and missing or non-finite values keep registration order. `authz-orm`'s access guard uses `95`, `intl-orm` uses `1000`. |
| `afterQueryCreation?(query)` | From the select, insert, update and delete constructors, for registered middlewares | Add constraints (`where`). The model and `QueryContext` are set; the table name, the caller's conditions and the insert payload are not. |
| `beforeQueryExecution?(query)` | Once per builder, before the driver call, for every builder type; also once for every select embedded in that builder as a sub-query, after the builder's own hooks | Inspect or rewrite the finished query, eg. `forceColumn()` on an insert. May be async; awaited in order. A select with `CorrelationSource !== undefined` is a sub-query. |
| `afterQueryExecution?(query, result)` | Once per builder, after the driver call | React to the raw result. Awaited in order. |
| `transactional?(query)` | Before the before-hooks, only when no transaction is in scope | Return `true` to run before-hooks, statement and after-hooks in one `driver.transaction()`. Must answer synchronously. |
| `afterQuery?(data)` | After the driver call, unless `asRaw()`; once per stream batch | Transform the raw rows. |
| `modelCreation?(row)` | Per row of a model select; reverse pipeline order | Return the model instance for the row, or `null` to fall through. |
| `afterHydration?(models)` | After hydration; all middlewares in parallel | Load or attach related data. |
| `onJoin?(join)` | For every table a select joins, each time its SQL is built, on the middlewares registered for the joined table and those attached to the select | Add a condition to that join's `ON` with `join.on(function () { ... })`. Synchronous. |

A middleware that adds a condition every row of the statement must meet marks the statement it added `RowFilter = true`, so a recursive query keeps it in its recursive member; the ORM sets it on nothing. `groupWhere()` leaves a marked statement beside the group it makes of the others, so a middleware that runs later cannot hide it. `confinesEveryLevel(statement, model)` answers which statements the recursive member keeps (a marked row filter, or the soft-delete or archive filter `createQuery` added for `model`), so a middleware that regroups the where keeps the same ones beside its group. It leaves HAVING statements out first, and keeps beside the group only a row filter joined by AND: one joined by OR stays inside the group, where it cannot widen the rows past the group's condition, as tenancy-orm's `confine()` does:

```ts
import { WhereBoolean, WhereStatement, confinesEveryLevel } from '@spinajs/orm';

const conditions = query.Statements.filter((s) => !(s instanceof WhereStatement && s.IsAggregate));
const beside = conditions.filter((s) => confinesEveryLevel(s, query.Model) && (s.RowFilter !== true || s.Boolean === WhereBoolean.AND));
```

`builder.attachMiddleware(middleware)` adds a query middleware to that builder only. It is sorted into the builder's list by `order` and, among equal orders, runs after the registered ones. `beforeQueryExecution`, `afterQueryExecution` and `transactional` are called for it like for a registered one; `afterQueryCreation` is not, because the builder exists already. The same instance is added once. `clone()` of a select keeps it, and a query used as a sub-query runs it with the rest of its list. `builder.QueryMiddlewares` reads the list. `builder.removeMiddleware(middleware)` takes an attached one off again, by instance or by class; a middleware registered for the query cannot be removed from it and throws `InvalidOperation`. `builder.checkMiddleware(middleware)` answers whether the list holds it, registered or attached. Register a middleware for every builder when callers must not be able to forget it; attach it when a builder method is what asks for it. The list cannot change while the builder runs its `beforeQueryExecution` hooks, nor while the sub-queries it embeds run theirs: `removeMiddleware()`, and `attachMiddleware()` of a middleware with an execution hook, then throw `InvalidOperation`; a middleware with result hooks only can be attached then (a relation is attached when the query compiles). A clone holds the same middleware instance, so state the instance keeps is shared by the clone and its source. A builder merged into another one by a belongs-to `populate()` (one that is not `@Recursive()`, which runs a query of its own) or by a join callback hands over its SQL only (columns, conditions, sorts): the middlewares attached to it stay with it and do not run, and its `Context` stays too. The one exception is the `afterHydration` of a middleware attached to a belongs-to populate's query (the `this` of the populate callback): it runs over the joined models when that query populates relations of its own. The junction query of a many-to-many `populate()` takes over the middlewares attached to the populate's query that have result hooks only; one with an execution hook is dropped and does not run. The loads of a to-many relation run the relation's own query, not the populating one, so they do not get the middlewares attached to the populating query.

`writeStatementOf(query)` tells a middleware or a bulk hook whether the builder writes rows of a model: it returns `{ kind, query, model }` for an insert, update or delete built on a model (`kind` is `'insert'`, `'update'` or `'delete'` and narrows `query` to that builder) and `undefined` for a select, a schema builder or a builder without a model. A soft delete is an `'update'`. `query.Context.instanceWrite` is `true` on the statement of an instance write; only the ORM sets it. See [Bulk hooks](26-model-hooks.md#bulk-hooks).

```ts sample
import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@spinajs/di';
import { extractModelDescriptor, InsertQueryBuilder, IWhereBuilder, QueryBuilder, QueryMiddleware } from '@spinajs/orm';

export const tenantContext = new AsyncLocalStorage<{ tenantId: number }>();

function hasTenantColumn(query: QueryBuilder): boolean {
  const descriptor = query.Model ? extractModelDescriptor(query.Model) : null;
  return descriptor !== null && descriptor.Columns.some((c) => c.Name === 'TenantId');
}

@Injectable(QueryMiddleware)
export class TenantMiddleware extends QueryMiddleware {
  public order = 50;

  public afterQueryCreation(query: QueryBuilder): void {
    const tenant = tenantContext.getStore();
    if (!tenant || !hasTenantColumn(query) || query instanceof InsertQueryBuilder) {
      return;
    }

    // select, update and delete builders all mix in WhereBuilder
    (query as unknown as IWhereBuilder<unknown>).where('TenantId', tenant.tenantId);
  }

  public beforeQueryExecution(query: QueryBuilder): void {
    const tenant = tenantContext.getStore();
    if (tenant && query instanceof InsertQueryBuilder && hasTenantColumn(query)) {
      // the payload exists only now; values() ran after construction
      query.forceColumn('TenantId', tenant.tenantId);
    }
  }
}
```

## Registering for some queries

A middleware registered with `when: forQueries(filter)` is put only into the builders the filter matches, and asked
`onJoin` only for the joins it matches. Every other builder neither builds nor holds it.

```ts
@Injectable(QueryMiddleware, { when: forQueries({ models: [Invoice], methods: [QueryMethod.SELECT] }) })
export class InvoiceReadMiddleware extends QueryMiddleware {}

DI.register(AuditDeletes).as(QueryMiddleware, { when: forQueries({ methods: [QueryMethod.DELETE, QueryMethod.TRUNCATE] }) });
```

| `IQueryTargetFilter` field | Matches |
| --- | --- |
| `models` | The listed models and their subclasses, or the models a predicate `(model) => boolean` accepts. A builder without a model does not match. `Model.truncate()` builds a truncate without a model; name its table in `tables`. |
| `tables` | The builder's table, compared without case and schema (`invoice`, `Invoice` and `"dbo"."invoice"` are one table). A builder with a model and no table yet is compared by the model's table; one with neither does not match. An index builder (`CREATE INDEX`) has no table here. |
| `methods` | The `QueryMethod` of the builder: `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, or `SCHEMA` for the other schema builders, `schema().raw()` included. `executeSql()` and the session settings builder have none and do not match. `Model.destroy()` of a `@SoftDelete` model builds an `UPDATE`. |

An unset field matches every builder; the fields of one filter must all match; one entry of a field is enough.
`forQueries({})` and no `when` at all both mean every builder, as before.

- The condition reads `builder.QueryTarget`: `{ model, table, method }`. A model query has its model's table from the
  start; a builder from `driver.select()` gets its table from `from()`.
- `setTable()` and `from()` resolve the registered middlewares again when the table changes: a middleware registered
  for the new table joins the list without `afterQueryCreation` (the builder exists already), one registered only for
  the old table leaves it, and attached middlewares stay. While the builder runs its `beforeQueryExecution` hooks a table
  change throws `InvalidOperation`.
- `onJoin` is asked of the middlewares registered for the joined model and table with method `SELECT`, then of those
  attached to the select, in `order`. The middlewares of the select itself are not asked unless they are registered
  for the joined table too. One build resolves the list once per joined model and table.
- A builder class of your own with a query method of its own declares it as a getter, not a field: the base
  constructor reads it before your constructor runs.

  ```ts
  export class UpsertQueryBuilder extends InsertQueryBuilder {
    protected get queryMethod(): QueryMethod {
      return QueryMethod.INSERT;
    }
  }
  ```

- A list for a query includes `@NewInstance()` middleware classes and factory registrations, which the plain
  `DI.resolve(Array.ofType(QueryMiddleware))` leaves out: a `@NewInstance()` middleware gets an instance per builder.
- The conditions run on every builder construction and for every joined table of every build; keep them cheap.

`when` holds the static shape of a query: its model, table and query method, and registries filled when the classes
were decorated (an `@AccessResource` lookup, `DI.has(...)`). The hook holds what exists only at run time: marks on the
builder, `query.Context`, an async-local scope, configuration the instance reads. A static check left in a hook, such as
`if (join.table !== 'customer') return;`, belongs in `when`.

## Conditions on joined tables

`beforeQueryExecution` sees the statement, not the tables it joins. `onJoin` is called for each of them while the SQL
is built: a to-one populate at any depth, a join you write (`leftJoin(Model)`), a join inside a populate callback and
the target of a many-to-many relation. A join by the name of a many-to-many relation is two joined tables: the junction
table, with its model and no `relation`, and the target.

| `join` member | Meaning |
| --- | --- |
| `table`, `alias` | The joined table and the alias its columns are read under. |
| `model` | The model the join names (`leftJoin(Model)`, a join by relation name). `undefined` for a to-one populate and a many-to-many target: read `relation.TargetModel`. |
| `relation` | The relation the join follows, when it follows one. |
| `method` | The `JoinMethod`. |
| `query` | The select whose SQL is being built: the query you hold, or a sub-select, a junction select or a has-many child query the ORM built. |
| `executing` | `true` when the SQL is built for a statement the driver is about to run, `false` when `toDB()` was called to print it or by `stream()` on its source. |
| `on(condition)` | ANDs `condition` with the rest of the `ON`, in brackets of its own. `this` is a where builder on the joined table and its model (`model`, else `relation.TargetModel`): a column name is qualified with the join's alias. |

`IJoinDescription` is the type of the join without `query`, `executing` and `on()`. A dialect's join statement passes one to `joinConditions(join, lists)` of the select builder, which asks the middlewares and returns the conditions to write into the `ON`. Pass the `lists` argument of `build(into, lists)` on unchanged: this `JoinMiddlewareLists` map keeps the middlewares of each joined model and table for one build.

With a `QueryResultCache` registered ([Query result cache seams](27-query-result-cache.md)) the select builder compiles the statement itself, once, before the cache is asked, and the driver runs that compilation. That compile is the compile of an execution too: `executing` is `true` in it.

```ts sample
import { Injectable } from '@spinajs/di';
import { Connection, forQueries, Model, ModelBase, Primary, QueryMiddleware } from '@spinajs/orm';
import type { IQueryJoin } from '@spinajs/orm';

@Connection('default')
@Model('customer')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Region: string;
}

export const region = { current: 'eu' };

@Injectable(QueryMiddleware, { when: forQueries({ models: [Customer] }) })
export class RegionJoinMiddleware extends QueryMiddleware {
  public onJoin(join: IQueryJoin): void {
    const current = region.current;
    join.on(function () {
      this.where('Region', current);
    });
  }
}
```

`Invoice.query().populate('Customer')` then compiles to
`LEFT JOIN customer ... ON <keys> AND ( $Customer$.Region = ? )`: an invoice whose customer is in another region is
still returned, and its `Customer` relation is empty. Invoice queries never hold `RegionJoinMiddleware`; customer queries
and every join of `customer` do.

A driver that does not extend `SqlDriver` wraps the compile of every statement it runs in
`asExecutionBuild(() => builder.toDB())`, or its joins read `executing: false`.

## Statements of a relation list's `sync()` and `update()`

```ts
query.Context.relationSync; // { readonly relation: string; readonly owner: Constructor<ModelBase> } | undefined
```

`query.Context.relationSync` names the relation list that built a statement: `relation` is the relation's property name on the owner, `owner` the owner's model class. It is set on the statements a [relation list's](06-relations.md) `sync()` or `update()` builds itself: the many-to-many select of existing links, the many-to-many check whether the key of a new member is stored, the one-to-many check that a new member's key is not a row of another owner, the one-to-many orphan delete or soft-delete stamp and the many-to-many orphan delete of junction rows. It is `undefined` on every other builder, the member and junction inserts of `sync()` included (members are inserted through `ModelBase.insert`, links through a plain insert on the junction model). A `clone()` of such a statement carries it, like the rest of the builder's context. It is there in the `sync()` callback (`this.Context.relationSync`) and from `beforeQueryExecution` on, not in `afterQueryCreation`, which runs inside the builder's constructor.

`query.Context.unconfined` names the code that built a statement on rows no scope can confine, for the refusal: an audit trail's table holds the events of every tenant. `@spinajs/audit-orm` sets it on the reads of a trail asked with `allScopes: true`. A package that confines statements to a scope refuses such a statement inside a narrower one: `@spinajs/tenancy-orm` throws `NotSupported` inside a tenant ([What is refused](../tenancy-orm/02-tenant-models.md#what-is-refused)). Set it on a statement of your own that reads or changes the rows of every tenant.

`query.Context.scopedBy` names the column in which each row of the statement's table records the scope it was written in, such as an audit trail's `tenant`. `@spinajs/audit-orm` sets it on the other reads and the erasures of a trail, `readDecisionRecord` of `@spinajs/authz-orm` on its read of the decision log (`tenant`). A package that confines statements to a scope filters such a statement to its own rows: `@spinajs/tenancy-orm` appends `column = <tenant id>` inside a tenant ([What is confined](../tenancy-orm/02-tenant-models.md#what-is-confined)). With `unconfined` also set, the statement is refused.

## Builder context

Every builder has a property `Context`: a plain object in which packages and applications keep what they declared on the query. Declare your member once, with its type, then read and write it in place:

```ts
declare module '@spinajs/orm' {
  interface BuilderContext {
    trace?: { readonly label: string };
  }
}

const query = Invoice.query();
query.Context.trace = { label: 'nightly export' };
query.Context.trace?.label; // 'nightly export'
```

- Every builder kind has it: select, insert, update, delete and the schema builders. The `this` of a `sync()` callback has it too.
- `clone()` gives the copy its own `Context` with the same members. The pages of a keyset `stream()` and the copies a statement makes of its sub-queries are clones of that builder; the loads of a hasMany, many-to-many or recursive relation are clones of the relation's own query (the `this` of the populate callback), so they carry its members, not those of the query that populates.
- The copy is one level deep: a member is the same object on a builder and on its clones. Replace a member (`query.Context.trace = { ...query.Context.trace, label: 'x' }`), never edit it in place, and declare its type `readonly` so the compiler says so.
- A builder that is merged into another one (`state().execution.kind` is `merged`) hands none of its `Context` members over; a query extension decides in `onMerge` what a lost member means. What happens to its middlewares is under [Query middleware hooks](#query-middleware-hooks).
- A sub-query has a `Context` of its own. The members of the statement around it do not reach it.
- Name your member after your package or application. Two packages that declare one name with different types do not compile together.
- Keep what belongs to one execution (rows read before a write, a pending check) in the middleware, not here: a member follows the query to every later clone.
- `Context` is public: any code that holds the query can read and write it.
- `builder.QueryContext` is unrelated: it is the kind of statement (`QueryContext.Select`, ...).

## Sub-queries

A query used inside another one (`whereExist()`, `whereNotExists()`, `whereIn()` and `whereNotIn()` with a query or a
relation name) is compiled into that statement. When the statement executes, `beforeQueryExecution` of the sub-query's
own query middlewares runs for it: after the statement's own before hooks, before the SQL is built, an outer sub-query
before the ones nested in it. A middleware that filters a table filters it inside a sub-query with the same code:

```ts
public beforeQueryExecution(query: QueryBuilder): void {
  if (!(query instanceof SelectQueryBuilder) || query.Table !== 'customer') {
    return;
  }

  // groupWhere() first: an orWhere the caller wrote cannot leave the group
  query.groupWhere().where('Region', region.current);
}
```

`Invoice.query().whereExist('Customer')` then asks for invoices with a customer in the current region.
`query.CorrelationSource !== undefined` tells a sub-query from a statement. Only the before hooks run for a sub-query:
not `afterQueryCreation` again, not `transactional`, not `afterQueryExecution`, no result middleware.

`groupWhere()` leaves HAVING conditions, the groups of nested relations and the ORM's own conditions (the soft-delete
and archive filters, a keyset page predicate, the correlation of a `whereExist()` sub-query) beside the group; those are
ANDed either way, and a recursive query keeps the soft-delete and archive filters in every level only while they stay
top-level.

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `QueryMiddleware` | Hooks a builder: execution hooks `afterQueryCreation`, `transactional`, `beforeQueryExecution`, `afterQueryExecution` and result hooks `afterQuery`, `modelCreation`, `afterHydration`, all optional, ordered by `order`. `IQueryMiddleware` is its shape. | Relation, discrimination and boolean-column middlewares, attached by the ORM | Extend it and register it for every builder, register it for some queries with `when: forQueries({ ... })`, or attach an instance or a plain object to one builder with `builder.attachMiddleware(m)`. |

## Important behaviour

- `afterQueryCreation` runs inside the constructor, before `createQuery()` sets the table and before the caller's `where()` / `values()`. `beforeQueryExecution` and `afterQueryExecution` run for every builder that executes, schema builders included.
- The before hooks of a sub-query run when its statement executes, once per execution: a clone, every page of a keyset `stream()` and a hasMany relation load run them for their own copy of the sub-query. Sub-queries are found in groups, join callbacks, condition columns and to-one populate callbacks, on selects, updates and deletes. `toDB()` called to print runs no hook, so a printed query carries the sub-query as you wrote it. A second `stream()` of the same builder runs the sub-query's hooks again on the copy the first one changed, so the filters add up; stream a `clone()` for each run. Two streams of one builder at once both write into its sub-query: each reads with the filters of both, or rejects with `InvalidOperation`.
- A sub-query attached while the SQL is built (inside a `Lazy` callback) cannot run its hooks. A statement that executes with one rejects with `InvalidOperation`. Attach the sub-query before the statement runs.
- A sub-query nested deeper than 16 levels rejects with `InvalidOperation`.
- A raw sub-select (`RawQuery`) is SQL text; no hook sees it. `driver.execute(builder)` runs no hook, for the builder or for its sub-queries.
- `clone()` does not run `afterQueryCreation` again. It copies the statements, which already carry the middleware constraints.
- When a middleware asks for a transaction, a throwing before-hook skips the statement and rolls back; a throwing after-hook rolls the statement back. Without a transaction an after-hook error cannot undo the statement.
- Inside a caller's `driver.transaction()`, `transactional()` is not asked and no savepoint is taken; the hooks and the statement join the caller's transaction.
- Query middlewares are resolved from the root DI container, so they apply to every connection. A builder holds the ones registered for its `QueryTarget`; see [Registering for some queries](#registering-for-some-queries).
- A registered middleware with result hooks sees every builder. Its `afterQuery` gets the result of every statement that executes, a write result and a schema query included, so it must return what it does not recognise unchanged. Its `modelCreation` and `afterHydration` run on every model select that executes, a relation loaded by its own query included; a belongs-to populated through a join is not such a query. Its models are handed to no registered middleware, only to the `afterHydration` of middlewares attached to the relation query (the `this` of the populate callback), and those only when the relation query populates relations of its own.
- `onJoin` runs every time the SQL is built, so a clone and every page of `stream()` read the middleware again, and nothing is kept on the builder. It also runs when `toDB()` is called only to print a query; `join.executing` tells the two apart.
- `onJoin` is synchronous. A middleware that needs a database round trip decides in `beforeQueryExecution`, keeps the decision on the builder and writes it in `onJoin`.
- `onJoin` is not called for a raw join (`innerJoin(RawQuery)`), which is SQL text, nor for the join of a recursive query to itself. A throw from `onJoin` fails the query.
- A raw join's table gets no condition from any middleware. A middleware that must confine every join can see a raw join in `beforeQueryExecution` as a `JoinStatement` whose `Joined.table` is `undefined`.
- A condition in `ON` does not remove rows of the joined side of a `RIGHT` or `FULL OUTER` join. A middleware that must confine those reads `join.method` and throws.
- The ORM makes one `RIGHT` join itself, with `join.relation` set to a many-to-many relation: the target of `whereExist(relation, callback)`. The `WHERE` of the junction select drops the target rows the `ON` did not match, so a condition in `ON` confines them.
- The target of a many-to-many `populate()` is an `INNER` join, so a condition in `ON` removes the member from the list; the owner stays.
- A many-to-many `populate()` inside a query selects from the junction table, while the builder's model is the target. A middleware that adds a column condition in `beforeQueryExecution` names the table in `forQueries({ tables: [...] })`, so that it is not asked for this select, and confines the target in `onJoin`. With `models` alone its condition reaches the junction table.
- That select asks no middleware of the junction model. Where the junction rows must be filtered, use the static populate (`Board.populate('tags', id)`) or the list's own (`board.tags.populate()`), which build a query of the junction model.
- On a recursive query (`withRecursive()`) a join reaches only the recursive member of the CTE, so `join.query` is that member's select, not the builder you hold.
- A select written into a schema statement (a view body, the filter of a table clone with data, an event action) is built with `join.executing` `false`, and no query middleware sees it. A view body and an event action are stored and run later; the filter of a table clone runs once, inside the `INSERT ... SELECT` that copies the rows, unconfined like the rest of that schema statement.

## Best practices

- Add a condition that needs nothing of the finished query in `afterQueryCreation`. Use `beforeQueryExecution` for one that depends on the table, the caller's conditions or something async, and to inspect or amend the payload with `getColumnValues()` / `forceColumn()`.
- Set `order` on every middleware that depends on another one, eg. translate after scoping.

## Patterns and antipatterns

```ts
// Don't: values() has not been called yet, the payload is empty here
public afterQueryCreation(query: QueryBuilder) {
  if (query instanceof InsertQueryBuilder) query.forceColumn('TenantId', tenantId);
}

// Do
public beforeQueryExecution(query: QueryBuilder) {
  if (query instanceof InsertQueryBuilder) query.forceColumn('TenantId', tenantId);
}
```

## Related

- [Query builder](05-query-builder.md): the steps of a query, and where each hook runs.
- [Scopes and builder extensions](16-scopes-and-builder-extensions.md): methods a caller calls, instead of a rule that always runs.
- [Model hooks](26-model-hooks.md): code around the writes and loads of one model.
- [Write capture](25-write-capture.md): the rows a write reached.
- [Relations](06-relations.md): the relation middlewares the ORM attaches.
