# Tenant models

A model declared with `@Tenant()` belongs to one tenant per row. Every statement built from the model is confined to the
tenant scope of `@spinajs/tenancy` it runs in, and a statement with no scope throws. This is row mode: all tenants
share one table and a tenant column tells the rows apart.

## How it works

1. `@Tenant()` or `registerTenantModel()` declares the class on its model descriptor. A subclass of a declared class is a tenant model too.
2. The Orm resolves `TenantScopeMiddleware` (a `QueryMiddleware`, `order = 80`). It is registered with
   `when: forQueries({ methods: [SELECT, INSERT, UPDATE, DELETE, TRUNCATE] })` and no model or table filter, so its
   `beforeQueryExecution` runs for every select, insert, update, delete and truncate, with or without a model; the
   other schema builders and raw queries do not hold it.
3. The middleware reads the statement scope: `.acrossTenants(reason)` on the builder (see
   [Across tenants](03-across-tenants.md)), else `tenantScope()` of `@spinajs/tenancy`.
4. It finds the tenant model the statement targets. A statement that touches no tenant table passes unchanged.
5. With no scope it throws `TenantRequired`.
6. A statement of another model on a tenant table, or of a tenant model on another table, is refused inside a tenant
   and passes in the all-tenants scope, except an update that writes the tenant column, which throws
   `InvalidOperation` in every scope (see [What is refused](#what-is-refused)). A statement without a model on a tenant
   table is confined (see [Statements without a model](#statements-without-a-model)).
7. In a tenant scope:
   - an insert gets the tenant column set on every row; a row that carries another tenant throws `TenantMismatch`;
   - a select, update or delete gets `AND <column> = '<tenant>'` after the caller's conditions, which are grouped first.
8. In the all-tenants scope an insert must set the tenant column on every row to a tenant id, spelled as a tenant scope
   accepts it (1 to 64 characters of a-z, 0-9, `_` and `-`, `isTenantId()`), so `' '` or `'T1'` is refused too
   (`TenantRequired` otherwise); other
   statements get no tenant predicate, but an update that writes the tenant column, or sets a key that is no declared
   column of the model, still throws `InvalidOperation`.
9. Before the ORM converts a model instance for an insert (`create()`, `getOrCreate()`, `new Model().insert()`, `Model.insert(instance)`, `save()`), `TenantInsertHook`, a `ModelHook` of `@spinajs/orm` with `order = -100`, applies step 7 and 8 to the instance: in a tenant scope it sets an empty tenant column to the tenant and throws `TenantMismatch` for another tenant's id; with no scope it throws `TenantRequired`; in the all-tenants scope the instance must name its tenant. The middleware then checks the statement as for any insert. `getOrCreate(null, data)` looks the row up before that: when the unique key of the model includes the tenant column, `data` has to name the tenant, also inside a tenant scope, or the call throws `InvalidArgument`. On MySQL a tenant column that is part of the primary key is not reported as missing: always pass it.
10. `TenantJoinMiddleware` (a `QueryMiddleware`, `order = 80`, registered with `when: forQueries({ methods: [SELECT] })`)
   is asked for every table a select joins, each time its SQL is built. For a tenant table, joined through its tenant
   model or by its name, it adds
   `AND ( <join alias>.<column> = <tenant id, bound> )` to the join's `ON`; with no scope a statement that is about to run
   throws `TenantRequired`, and `toDB()` called by hand prints the join without a tenant condition; a join it cannot
   confine is refused (see [What is refused](#what-is-refused)).

On a connection with tenant settings, step 4 also applies the [one scope per transaction](04-transactions.md) rule.

## Sub-queries

The middleware takes each select compiled into another statement through steps 3 to 8 as if it were a statement,
depth first, after the statement itself. It finds them
in `whereIn(column, query)`, `whereNotIn`, `whereExist(query)`, `whereNotExists`, `whereExist('relation')` of every
relation kind (for a many-to-many relation that is the junction select), nested groups, join callbacks,
`selectCondition()` columns, the callback of a to-one `populate()`, and inside other sub-queries. It does this for
selects (with `first()`, `selectCount()`, `resultExists()`, offset and keyset pages, `stream()`), updates and deletes.
Since `@spinajs/orm` runs the before hooks of embedded selects, the middleware also runs for each one; the walk here
confines them first, and the second pass adds nothing.

- Inside a tenant, a sub-query on a tenant model gets the tenant condition, grouped like a statement's: an `orWhere`
  inside it cannot leave the tenant. The statement around it may be on a shared table.
- With no tenant scope, a sub-query on a tenant model throws `TenantRequired`, also when the statement around it is on
  a shared table.
- A sub-query on a tenant table without the model (`driver.select().from('invoice')`) throws `NotSupported` inside a
  tenant.
- A sub-query on a shared table is left as it is.
- `.acrossTenants(reason)` widens the builder it is called on: on a sub-query it widens that sub-query only, and on a
  statement it does not widen the statement's sub-queries (see [Across tenants](03-across-tenants.md)).
- A sub-query that ran on its own before it was attached, is used twice, or is cloned after it was confined gets the
  condition once: a builder whose conditions already end in the `AND <column> = '<tenant>'` this middleware added for
  the current tenant is not confined again; the same condition written by the caller is not taken for it. A query that is attached cannot run on its own
  ([Filtering](../orm/28-filtering.md#important-behaviour)).
- On a connection with tenant settings a sub-query counts as a statement of the transaction: one in another scope than
  the statement around it throws `TenantSwitchDenied` inside a transaction.

```ts
await runInTenant('t1', async () => {
  // SELECT * FROM carrier WHERE name IN ( SELECT code FROM invoice WHERE tenant_id = 't1' )
  await Carrier.query().whereIn('name', Invoice.query().select('code'));
  // only invoices of t1 that have a line of t1
  await Invoice.query().whereExist('Lines');
});

await Carrier.query().whereIn('name', Invoice.query().select('code')); // throws TenantRequired: no tenant scope
```

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Tenant(options?)` | model class | `isolation`, `column`, `rls` | Declares the class and its subclasses as a tenant model |

`registerTenantModel(Model, options?)` does the same for a model of a package you do not own.

Declare tenant models before the application boots. Once the Orm is resolved, a new declaration throws
`InvalidOperation`, through `registerTenantModel()` and through the decorator applied by hand
(`Tenant(options)(Model)`).

Declare a class the Orm lists, or an abstract base without a table. A class that extends a model and has no `@Model()`
of its own is not listed, and the ORM runs its statements as the model it extends:

```ts
@Model('depot')
class Depot extends ModelBase {}

class TenantDepot extends Depot {} // no @Model(): TenantDepot.all() runs as Depot

registerTenantModel(TenantDepot); // refused at the first statement
```

With such a declaration `Any`, `ofTable()`, `all()` and `rlsModels()` of [`TenantModels`](#tenantmodels) throw
`InvalidOperation`, and so does every select, insert, update, delete and truncate of the application and every change
of tenant scope, until the declaration is fixed: give the class its own `@Model()`, or declare the model it extends.

Two tenant models of one class name must map the same table. Declaring a second class of a name on another table
throws `InvalidOperation`; rename one of them. The table compared is the one the class maps when it is declared: with
`@Tenant()` below `@Model()` that is the inherited table, so on a tenant model that extends another model put
`@Tenant()` above `@Model()` when its module may be loaded twice (from `src` and from `lib`).

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `isolation` | `'row' \| 'schema'` | `tenancy.orm.isolation` | `'schema'`: a table per tenant schema, see [Schema mode](05-schema-mode.md) |
| `column` | `string \| false` | `tenancy.orm.column` | Name of the tenant column, `[A-Za-z_][A-Za-z0-9_]*`. `false` throws `InvalidArgument` in row mode. A schema-mode model has one only when it names it |
| `rls` | `boolean` | `tenancy.orm.rls` | Row mode only: `true` on a schema-mode model throws `InvalidArgument` at its first use. Turns on the [transaction rule](04-transactions.md) for the model's connection and, on PostgreSQL and PGlite, the tenant session settings for [row level security](06-row-level-security.md) |

A `column` that is no column name throws `InvalidArgument` at declaration; TypeScript types the other options. Declaring
a class twice with the same options is a no-op; with other options it throws `InvalidArgument`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `tenancy.orm.isolation` | `string` | `row` | `row`, `schema` | Isolation of a model that sets none |
| `tenancy.orm.column` | `string | false` | `tenant_id` | column name; `false` is refused in row mode, `true` by the schema | Tenant column of a model that sets none |
| `tenancy.orm.rls` | `boolean` | `false` | `true`, `false` | `rls` of a model that sets none |
| `tenancy.orm.rlsBypassRole` | `string` | unset | a role name | Role the all-tenants scope lets through under [row level security](06-row-level-security.md) |
| `tenancy.orm.maxOpenPlacements` | `integer` | `200` | 1 or more | Schema mode: tenant connections kept registered; the least recently used idle one is removed for a new one |
| `tenancy.orm.idleCloseMs` | `integer` | `300000` | 0 or more | Schema mode: a tenant connection idle this long closes its pool; `0` keeps it open |
| `tenancy.orm.pool` | `object` | `{ "Min": 0, "Max": 2, "IdleTimeout": 10000 }` | `Min`, `Max`, `IdleTimeout`, `AcquireTimeout` | Schema mode: the pool of a tenant connection. `Min`, `Max` and `IdleTimeout` come from this key or its default; only `AcquireTimeout` falls back to the base connection's `Pool`, whose size would multiply by the number of open tenants |

```json
{ "tenancy": { "orm": { "isolation": "row", "column": "tenant_id", "rls": false } } }
```

The keys are read on every statement, so a reloaded configuration applies at once.

## Schema

The model declares the tenant column itself; the package adds no column and no migration for it.

| Column | Type | Meaning |
| --- | --- | --- |
| `tenant_id` (or the configured name) | should be `varchar(64) not null` and indexed; the package checks only that the column exists | Id of the tenant that owns the row |

A table with no such column is refused at the first statement on the model. Make every unique index of a tenant table
include the tenant column: otherwise an insert, or an insert-or-ignore, tells a caller that a key exists in another
tenant.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `TenantScopeMiddleware` | `QueryMiddleware`, registered with `@Injectable(QueryMiddleware, { when: forQueries({ methods }) })` at import (step 2); a subclass registered without that `when` is listed for every builder and skips the ones that are not statements | `TenantScopeMiddleware` | none | Subclass it and override `confineStatement(query, target, scope)`, which runs for a statement of the tenant model on its own table, and inside a tenant for a statement without a model (`driver.select()`, `insert()`, `update()`, `del()`) on a tenant table. Every registered `QueryMiddleware` runs, so register the subclass with `DI.register(MyMiddleware).as(QueryMiddleware)` after `DI.unregister(TenantScopeMiddleware)`, before the first query is built, or both run |
| `TenantJoinMiddleware` | `QueryMiddleware`, registered with `@Injectable(QueryMiddleware, { when: forQueries({ methods: [SELECT] }) })` at import | `TenantJoinMiddleware` | none | It implements only `onJoin`, the rule for joined tables. Replace it the same way as `TenantScopeMiddleware`; without it joined tenant tables are not confined |
| `TenantInsertHook` | `ModelHook`, registered at import with `@Injectable(ModelHook, { when })` whose `when` accepts the tenant models and their subclasses, so it is built and asked only for them | `TenantInsertHook` | none | Subclass it and override `beforeInsert(ctx)`; register the subclass after `DI.unregister(TenantInsertHook)`, or both run, preferably with the same condition: `DI.register(MyHook).as(ModelHook, { when: (model) => DI.resolve(TenantModels).has(model) })`. Registered without `when` (`DI.register(MyHook).as(ModelHook)`), it is built for every model but still runs only for tenant models, through the inherited `appliesTo` |
| `TenantConnectionRouter` | `ConnectionRouter`, registered with `@Injectable(ConnectionRouter)` at import | `TenantConnectionRouter` | none | Schema mode needs it as the Orm's router. The Orm takes the last registered `ConnectionRouter`: with another one registered after it, every statement on a schema-mode model throws `InvalidOperation`. Subclass it to change `route(model, base)` and register the subclass with `DI.register(MyRouter).as(ConnectionRouter)` before the Orm resolves |
| `TenantPlacementMiddleware` | `QueryMiddleware`, registered with `@Injectable(QueryMiddleware)` at import, no `when`, `order = 79` | `TenantPlacementMiddleware` | none | It refuses any builder, with or without a model, that runs on a tenant connection outside that tenant's scope (`TenantMismatch`). Replace it the same way as `TenantScopeMiddleware`; without it a builder built inside one tenant can run inside another |

`order = 80` puts it ahead of the authz query middlewares (90 to 100), so their filter wraps a statement that is
already confined.

### TenantModels

`TenantModels` tells which models are tenant models, for tooling and other packages. It is a singleton registered in
the root container, so `DI.resolve(TenantModels)` and the container of a query (`query.Container.resolve(TenantModels)`)
return the same instance. A child container created with `isolateSingletons: true` builds an instance of its own,
which reads the Orm of that container and refuses a declared class which that Orm does not list.

| Member | Returns |
| --- | --- |
| `Any` | `true` when any model of the Orm is a tenant model |
| `has(model)` | Whether `model` or an ancestor is a tenant model; reads no configuration and never throws |
| `isolationOf(model)` | `'row'` or `'schema'` for a tenant model or its subclass, `undefined` for any other model; it does not check the model's other options, so a model that `of()` refuses still answers |
| `of(model)` | The `TenantModelEntry` of a class or its nearest declaring ancestor, or `undefined`; throws `InvalidArgument` when the options cannot be served (`column: false` in row mode, `rls` in schema mode) |
| `ofTable(table)` | `{ model, entry }` of the tenant model that maps `table`, in any letter case, on any connection, or `undefined`; `model` is the class that maps the table; throws as `of()` does |
| `all()` | One entry per ORM model that is or descends from a tenant model and has its own table; throws as `of()` does |
| `rlsModels()` | The model classes of `all()` whose tables carry [row level security](06-row-level-security.md) |

`Any`, `ofTable()`, `all()` and `rlsModels()` read the models of the Orm, indexed once per Orm and again when a class was
declared since, and throw `InvalidOperation` when a declared class maps a table and is [not a model of the Orm](#decorators); `has()`, `of()` and
`isolationOf()` answer for any class. The `tenancy.orm` defaults are read from the application's `Configuration` on
every call, so use the service once the Configuration is resolved. To change the answers in tests, register a subclass
in its place before it is first resolved: `DI.register(MyTenantModels).as(TenantModels)`.

`TenantModelEntry` holds `model` (the declaring class), `table` (`''` for an abstract base), `isolation`, `column`
(`''` for a schema-mode model that names none) and `rls`, with the model's options laid over `tenancy.orm`.

## Schema mode

On a connection whose ORM driver answers schema lookups ([Schema mode](05-schema-mode.md#which-connections-serve-schema-mode)) a model declared `@Tenant({ isolation: 'schema' })` has a table in every tenant's schema and
runs inside a tenant on a connection of that tenant. The rules below are for row mode; see
[Schema mode](05-schema-mode.md) for that mode, what it refuses and how it is sized.

## What is refused

| Statement | Error |
|---|---|
| with no tenant scope: any statement on a tenant table, or one that holds a [sub-query](#sub-queries) on a tenant model, or a select that joins a tenant table, when it runs | `TenantRequired` |
| a builder that goes through another model: a model that is no tenant model on a tenant table, a tenant model on another table, a many-to-many populate that involves a tenant model; table names match in any letter case | `NotSupported` inside a tenant; allowed in the all-tenants scope |
| `truncate` of a tenant table (`driver.truncate('invoice')`, `Model.truncate()`) | `NotSupported` inside a tenant: it would empty the table for every tenant; allowed in the all-tenants scope |
| a builder whose table name maps no model but may name a tenant table for some database: schema-qualified or quoted in the name (`'dbo.invoice'`, `'"invoice"'`), with an accent, a trailing space, a character a collation may ignore (a soft hyphen, a zero-width space, a control character, a Hangul filler) or a compatibility letter (`'ℐnvoice'`) | `InvalidOperation` inside a tenant and with no scope; name the table as the model does: the connection's schema (on MySQL and SQLite, `.database()`) decides where it is. A join of such a name (also from a model's select) is refused inside a tenant, and with no scope throws `TenantRequired` |
| a join of a tenant table through a model that is no tenant model on that table, by `populate()` of a to-one relation or by a join; a join by table name is confined instead (see [Statements without a model](#statements-without-a-model)) | `NotSupported` inside a tenant; allowed in the all-tenants scope |
| a join written with a `relation` to a tenant model and a `joinTable` but no `joinModel`, whose table is not the table of the relation's model (`innerJoin({ joinTable: 'carrier', relation: <Depot.Invoice>, ... })`) | `NotSupported` inside a tenant: the SQL reads the join's table, and the tenant column of the relation's model would be put on it; letter case does not count |
| a `RIGHT`, `FULL OUTER` or `CROSS` join of a tenant table | `NotSupported` inside a tenant: such a join also returns joined rows its `ON` does not match; the right join the ORM itself makes into the select of a many-to-many junction that is a tenant model is confined instead, and through a junction that is no tenant model it is refused too |
| an upsert (`onDuplicate()`, `orReplace()`, `InsertOrUpdate`, `InsertOrReplace`) on a tenant model | `NotSupported` inside a tenant |
| an update that writes or increments the tenant column. On a model: any key that is no declared column of the model is refused too. Without a model: the tenant column in another letter case, with accents, characters a collation may ignore or surrounding spaces | `InvalidOperation`, in every scope, also when the update does not go through the model |
| an update with no condition | `InvalidOperation` inside a tenant; write `.where(true)` to update every row of the tenant |
| an insert or update of a tenant table that sets a foreign key to a tenant model (declared by a `@BelongsTo` on the written model or a `@HasMany` on the target) to a value that names no row of the written row's tenant: a row of another tenant, or no row at all (`InvoiceTag.insert({ tag_id: <a tag of t2> })` inside `t1`) | `TenantMismatch`, in every scope, with or without a model, through `update(data)` too. In the all-tenants scope the tenant is the inserted row's, or for an update that of each row it changes. `NULL` is not checked. A raw SQL value for such a key, and an `increment()` of it, are refused with `InvalidOperation` |
| `@Tenant({ isolation: 'schema' })` on a connection that cannot serve [schema mode](05-schema-mode.md#which-connections-serve-schema-mode): MySQL, MSSQL, SQLite, or PGlite without `Options.Shared` | `NotSupported` (`TEN006`) |
| a statement marked with `query.Context.unconfined`: the reads of an audit trail that answer a state from every scope's events (orm-history's `asOf`, `latest`, `latestBefore` and its coverage, replay-orm's history reads, a trail read with `allScopes: true`) | `NotSupported` inside a tenant, also with no tenant model registered and for such a select embedded in another statement: those reads need the rows of every tenant; allowed with no scope and inside `runAcrossTenants(reason)` |

`archive()` writes `@Archived` and the instance's pending changes (every column for an instance never loaded or saved); call it inside the row's tenant.

## What is confined

A select, update or delete marked with `query.Context.scopedBy` names a column in which each row of its table records
the scope it was written in. Inside a tenant it is confined to `<column> = <tenant id>`: the caller's conditions are
grouped first, so an `orWhere` stays inside the tenant. This also holds with no tenant model registered and for such a
select embedded in another statement. Rows whose column holds no tenant or `'*'` (written with no scope or across all
tenants) are read only with no scope or inside `runAcrossTenants(reason)`.

```ts
const query = driver.select().from('shared_log');
query.Context.scopedBy = 'tenant';
await runInTenant('acme', () => query); // WHERE tenant = 'acme'
```

Only the statement's own table is confined: a table joined to a marked select is not filtered.

Inside a tenant these marked statements are refused:

- a select that is recursive (`withRecursive()`) or populates a to-one relation: `NotSupported`, because the condition
  would not reach the recursive part or the relation's conditions;
- an update that writes the marked column (to another tenant or to `'*'`), or that has no condition: `InvalidOperation`,
  as for a tenant model; write `.where(true)` to update every row of the tenant;
- any other statement (an insert, a truncate): `NotSupported`, because an insert stamps its own value and a truncate has
  no condition;
- a statement also marked with `unconfined`: refused as in [What is refused](#what-is-refused).

The audit trail tables of `@spinajs/audit-orm` are confined this way: inside a tenant, the trail reads (`of`, `since`,
`byActor`, `byTrace`, orm-history's `of`, `since`, `byActor`) answer the events written in that tenant, and `forget`
blanks only those. A change made across all tenants or with no scope is not among them.

The decision log of `@spinajs/authz-orm` is confined this way: inside a tenant, `readDecisionRecord`, every replay read
of a log row and `GET /authz/decisions/:id/explain` see that tenant's records only; any other id answers as an unknown
one.

## Statements without a model

Inside a tenant scope, a builder made without a model is confined like the model's own query when the table it names
is a tenant table: the table name, in any letter case, finds the tenant model that maps it and that model's tenant
column.

```ts
await runInTenant('acme', async () => {
  await driver.select().from('invoice').where('status', 'open'); // WHERE ( status = ? ) AND tenant_id = ?
  await driver.update().in('invoice').update({ status: 'void' }).where('Id', 7); // acme's row 7 only
  await driver.del().from('invoice').where('status', 'void'); // acme's rows only
  await driver.insert().into('invoice').values({ code: 'A-9' }); // tenant_id = 'acme'
});
```

The same rules apply as for the model: an update needs a condition and never writes the tenant column, an insert of
another tenant's id throws `TenantMismatch`, an upsert is refused. A column name in an insert that a database may take
for the tenant column (`TENANT_ID`, `tenant_id ` with a trailing space) is refused. With no scope these statements
throw `TenantRequired`; across tenants they run as written. A table that no tenant model maps is shared: nothing is
added to a statement on it, also when it has a column named like the tenant column. A view over a tenant table is
such a table: inside a tenant it returns every tenant's rows. To find the tables of your schema that no tenant model
maps, compare them with `DI.resolve(TenantModels).all()`. SQL text (`driver.execute('...')`,
`sql` templates) is not a builder and is not confined.

A join by table name (`leftJoin({ joinTable: 'invoice', ... })`, with or without a model on the select) of a tenant
table gets the tenant condition in its `ON`, from the tenant model that maps the table; a right, full or cross join of
a tenant table is refused inside a tenant. A join of a table name a database may take for a tenant table
(`'"invoice"'`, `'dbo.invoice'`) is refused inside a tenant with `InvalidOperation`, as such a statement is.

```ts
await runInTenant('acme', () =>
  driver.select().from('depot').innerJoin({ joinTable: 'invoice', joinTableAlias: 'inv', sourceTablePrimaryKey: 'invoice_id', joinTableForeignKey: 'Id', joinTableDriver: driver }),
); // the ON gets inv.tenant_id = 'acme': only the depots linked to acme's invoices
```

The foreign keys checked are those a `@BelongsTo` declares on the written model and those a tenant model's `@HasMany`
declares on it: `InvoiceLine.insert({ invoice_id: <an invoice of t2> })` inside `t1` is refused although only
`Invoice` declares `@HasMany(InvoiceLine)`. A `@HasMany` counts on the class that declares it, not on a subclass that
inherits it. When two models declare `@HasMany` on the same column, the value must name a row of each. The check reads the target table in the statement's transaction before the
write: one select per such key the statement sets, none when it sets no such key. A row inserted earlier in the same transaction
counts. An update in the all-tenants scope also reads the tenants of the rows it changes first. Inside a tenant the read
is confined like any other, so a key of another tenant and a key that names no row are refused the same way, without
telling whether another tenant has that row. A soft-deleted or archived target counts as a row.

## Recursive queries

A recursive query on a tenant table (`withRecursive()`, a `@Recursive()` has-many populate, a recursive select without
a model, also one compiled into another statement) runs inside a tenant with the tenant condition in both members of
the CTE: the anchor rows and every row the walk adds belong to the tenant. A row of another tenant is not in the result
and the walk does not go below it, so a row of the tenant whose parent belongs to another tenant is reached only as an
anchor of its own. The soft-delete and archive filters of the model confine every level of the walk too. Across
tenants the walk reads every tenant. A `@Recursive()` to-one relation is refused by the ORM before the tenant
middleware sees it.

```ts
await runInTenant('acme', async () => {
  // WITH RECURSIVE recursive_cte AS ( SELECT * FROM folder WHERE ( name = ? ) AND tenant_id = ?
  //   UNION ALL SELECT $recursive$.* FROM folder as $recursive$ INNER JOIN recursive_cte ... WHERE $recursive$.tenant_id = ? ) ...
  await Folder.where('name', 'root').withRecursive('parent_id', 'Id');
});
```

The tenant condition is marked `RowFilter` (`@spinajs/orm`), which is what keeps it in the recursive member; the
caller's own conditions pick the anchor rows only. A caller's own `where('tenant_id', ...)` carries no such mark, so the
statement is confined once more.

## What is not checked

The middleware sees query builders, not SQL text. It does not see `sql` templates, `driver.execute` with SQL text, raw
fragments inside a builder, or a `Lazy` condition. `driver.execute(builder)` and `executeStream(builder)` skip the query
middlewares, so a builder run that way is not confined either.

A join is confined when its SQL is built, also inside `driver.execute(builder)`; a raw join (`innerJoin(RawQuery)`) is
SQL text and is not.

It also does not look into:

- a foreign-key column that no relation declares, neither a `@BelongsTo` on its own model nor a `@HasMany` on the
  model it names, and the foreign keys of a table that is no tenant model (a shared model may name a row of any
  tenant). The keys of a many-to-many junction table are checked only when the junction is a tenant model that
  declares `@BelongsTo` to both sides;
- whether the named row still exists when the transaction commits: the check takes no lock. Declare a FOREIGN KEY in
  the schema for the database to hold it;
- in schema mode, a key to a row of a schema-mode parent: the parent's table is the tenant's own, so a FOREIGN KEY in
  the tenant schema holds it. A key to a row-mode parent is checked as in row mode.

In schema mode every tenant connection logs in with the base connection's database role, so the database does not
keep tenants apart: raw SQL, a `sql` template or a schema-qualified name (`other_tenant.invoice`) on a tenant
connection reads and writes another tenant's schema. The package sets the search path; it creates no role per tenant.

Put the tenant condition into those by hand. Such a statement reads the rows of every tenant, with or without a tenant
scope, and nothing throws.

A sub-query attached inside a `Lazy` callback (`where(new Lazy(fn))`, a `Lazy` join callback) exists only while the SQL
is built: the ORM refuses a statement that executes with one (`InvalidOperation`).

On PostgreSQL and PGlite, a model with `rls` and the migration of `tenant:rls` make the database confine such a
statement to the tenant in scope: see [Row level security](06-row-level-security.md).

Schema builders are not checked: a view over a tenant table, a table clone with data, or an event action carries every
tenant's rows, also through a select compiled into it. A select compiled into a view, a table clone or an event gets
the join's tenant condition only when it is created inside a tenant scope, and then it stores that tenant's id: create
schema objects outside a tenant scope.
An update or insert without a model is checked by the spelling of its keys, so a name that only the database's
collation treats as the tenant column is not caught there.

## Important behaviour

- The caller's conditions are grouped before the tenant predicate is added, so an `orWhere` cannot leave the tenant.
- A hasMany populate and every page of `stream()` are statements of their own and are confined the same way.
- A table a select joins is confined when it is the table of a tenant model: a to-one `populate()` at any depth, from a
  tenant model or a shared one, a join you write (`leftJoin(Model)`, `innerJoin('Relation')`), a join inside a populate
  callback. The tenant condition goes into the join's `ON`. A row whose foreign key points at another tenant's row
  comes back with the relation empty; the row itself stays. An inner join drops it.
- A condition on the joined columns (in the populate callback, or `where('Customer.name', ...)`) cannot match another
  tenant's row, so it drops the row that populates it.
- In the all-tenants scope and with `.acrossTenants()` on the select a joined table is not confined.
- The join rule runs every time the SQL is built, also when `toDB()` is called only to print a query. SQL printed with
  `toDB()` is not the SQL that runs. Inside a tenant the printed join carries the tenant condition, but the printed
  `WHERE` does not: that is added when the select runs. Outside a tenant scope the print carries no tenant condition at
  all and does not throw, while the same select throws `TenantRequired` when it runs. Do not send printed SQL to the
  database yourself: it is raw SQL, which the package does not check.
- The static `Model.populate(relation, owner)` is a select of the target model, confined like any other. It reads the
  owner through the owner model's own query, so the id of another tenant's owner gives no rows.
- The lazy `populate()` of a many-to-many list on a loaded row (`invoice.Tags.populate()`) is a select of the junction
  model with a to-one populate of the target, so it follows the two rules above instead of being refused.
- `whereExist()` with a callback on a many-to-many relation joins the target into the junction sub-query with a
  right join; the target is confined like any joined tenant table, so another tenant's row is never found. When the
  junction model is no tenant model it is refused inside a tenant (`NotSupported`): the package cannot tell that
  sub-query from a right join written by hand from the junction model, whose `WHERE` drops nothing. Declare the
  junction a tenant model (`@Tenant()` and a tenant column), or test the target in a sub-select with an inner join.
- A statement is confined when it executes, and a `clone()` taken afterwards keeps that tenant's condition, in its
  sub-queries too. Run in another tenant it returns no row; run in the all-tenants scope it returns the first tenant's
  rows only. Nothing leaks, but the answer is short. Build the query inside the scope it runs in, or clone a builder
  before its first run when it runs in more than one scope.
- A builder executes once: awaiting it again returns the first result, in whatever scope, with no query and no
  middleware.
- A model instance gets the tenant column set before the ORM converts it, so it holds the tenant id after the insert and reads clean. A plain object (`Model.insert({...})`) gets the column from the middleware and is not changed.
- `relation.update()` and `relation.sync()` of a one-to-many list write a new member that carries a key value as an
  upsert, so on a tenant target model they throw `NotSupported` for it inside a tenant. A new member without a key is a
  plain insert and a changed loaded one an update; both are written. A many-to-many list writes every new
  member as a plain insert, unless its key names a stored row: that row is only linked. Inside a tenant this lookup sees
  the rows of that tenant; a member whose key is not among them is inserted, and the insert fails when the key is taken.
- A many-to-many list's `update()` and `sync()` write the link of a saved member as a plain insert on the junction
  model, so a tenant junction model gets the tenant column from the middleware: inside a tenant the link is written for
  that tenant, also when the member is linked only in another tenant (that tenant's row is left as it is). Junction data
  of another tenant (`add(tag, { tenant_id: 't2' })` inside `t1`) throws `TenantMismatch` and nothing is written.
- Junction data given to `add(member, data)` becomes a junction model instance that the list writes with a statement of
  its own, not through `insert()`: `TenantInsertHook` does not run for it, so set the tenant column on it by hand.
  `add(tag, { note: 'urgent' })` makes `sync()` throw `OrmException: Field tenant_id cannot be null`; write
  `add(tag, { note: 'urgent', tenant_id: 't1' })`, or add the member without junction data.
- `relation.sync()` runs its select and orphan delete on the target or junction model, so inside a tenant they are
  confined like any other statement of the model.
- In the all-tenants scope an upsert never moves or overwrites a row of another tenant:
  - Before the write a select reads the rows its conflict target names (`onDuplicate(columns)`, or the key for a
    model's `InsertOrUpdate`), in parts for a large statement. A row of another tenant than the row written with that
    key throws `TenantMismatch` ("... conflicts on Id 2 with a row of tenant "t2", written for tenant "t1"; an upsert
    never changes a row of another tenant") and nothing is written. A row the database matched by its collation but not
    by text (`COLLATE NOCASE`, trailing spaces) is refused the same way, unless the statement writes one tenant and the
    row is of that tenant.
  - The update half carries `whenSame(<tenant column>)`: the driver applies it only to a row of the written row's
    tenant (see [onDuplicate](../orm/29-insert-update-and-delete.md#guarded-upserts)). A row of another tenant written after that
    select keeps every column; the upsert then changes nothing for that row and reports no error. The tenant column
    itself is never updated.
  - On MySQL an `onDuplicate()` without columns conflicts on any unique key, so no select is made and a conflict with
    another tenant's row only leaves it unchanged.
  - SQL Server: one row per statement, as orm-mssql's `MERGE` takes.
  - Refused with `NotSupported`: an upsert on a driver that does not declare `supportedFeatures().upsertGuard` (every
    SQL driver of this repository declares it), an update half with raw expressions, and every `orReplace()` /
    `InsertOrReplace` (a replace deletes the conflicting row).
- Import the package before the Orm resolves: the Orm adds `.acrossTenants()` and registers `TenantModel` and its
  migration only then. The middleware applies to every builder created after the import.

## Patterns and antipatterns

```ts
// Don't: a right join also returns the customers no invoice matches, so it throws NotSupported in a tenant
await Invoice.query().rightJoin('Customer');

// Do: populate the relation; another tenant's customer reads as no relation
const [invoice] = await Invoice.where('Id', 7).populate('Customer');
invoice.Customer.Value; // undefined when customer_id points outside the tenant
```

```ts
// Don't: name another tenant on an instance; it throws TenantMismatch before anything is written
await runInTenant('t1', () => new Invoice({ status: 'open', tenant_id: 't2' }).insert());

// Do: insert the instance in its tenant scope; the tenant column is set on it
const invoice = await runInTenant('t1', () => Invoice.create({ status: 'open' }));
invoice.tenant_id; // 't1'
```

## Examples

### Keep invoices per tenant

```ts
import { Column, Connection, Index, Model, ModelBase, Primary } from '@spinajs/orm';
import { Tenant } from '@spinajs/tenancy-orm';

@Connection('default')
@Model('invoice')
@Index(['tenant_id'])
@Tenant()
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public status: string;
}
```

```ts
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';

await runInTenant('t1', async () => {
  await Invoice.where({ status: 'open' });           // WHERE (status = 'open') AND tenant_id = 't1'
  await Invoice.insert({ status: 'open' });          // tenant_id is set to 't1'
  await Invoice.create({ status: 'open' });          // the instance gets tenant_id 't1'
  await Invoice.update({ status: 'void' }).where('Id', 7);
});

await Invoice.where({ status: 'open' });             // throws TenantRequired: no tenant scope

await runAcrossTenants('nightly billing', async () => {
  await Invoice.query();                             // every tenant, nothing added
});
```

`@Tenant({ column: 'org' })` names another column. A subclass of a tenant model is a tenant model, also under an
abstract `@Tenant()` base.

## Proving isolation

[`tenantIsolation()`](../testing-orm/03-tenant-isolation.md) of `@spinajs/testing-orm/tenancy` runs random reads and
writes inside one tenant and fails when one returns or changes a row of another. `tenantModels()` returns the entries
it takes; list belongs-to targets first. A subclass with a table of its own is listed under its base too, so keep each
model's own table:

```ts
import { extractModelDescriptor } from '@spinajs/orm';

const order: readonly object[] = [Customer, Invoice, InvoiceLine];
const report = await tenantIsolation({
  orm,
  tenants: ['acme', 'globex'],
  models: tenantModels()
    .filter((e) => order.includes(e.model) && extractModelDescriptor(e.model)?.TableName === e.table)
    .sort((x, y) => order.indexOf(x.model) - order.indexOf(y.model)),
  rows: (tenant, size) => seedInvoices(size), // runs inside runInTenant(tenant): the middleware stamps the tenant
});
```

A shape the middleware refuses (a right join of a tenant table, a row that names another tenant) shows in
`report.refused`, not as a failure. This package's own suite (`test/isolation-kit.test.ts`) runs it on SQLite, PGlite,
PostgreSQL and MySQL, and under row level security. It leaves out the two shapes [What is not checked](#what-is-not-checked)
names for joins until `v4-td-03a-to-one-join-tenant` (#1940) confines them: the `join` kind (the joined table of a
join), and `where-exist` over a many-to-many relation (its target table). A pinned seed shows the join leak, so that
branch must flip it.
Its `update-tenant` and `model-less-update-tenant` kinds expect every update that writes the tenant column to be
refused ("a row never changes its tenant").

## Related

- [Across tenants](03-across-tenants.md): widen one statement to every tenant.
- [Transactions](04-transactions.md): one tenant scope per transaction on a connection with tenant settings.
- [`@spinajs/orm`](../orm/README.md): query middlewares and builders the package hooks into.
