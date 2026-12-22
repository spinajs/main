# Declaring access resources

`@AccessResource(type)` turns an ORM model into an authz resource type. `@Parent`, `@Owner` and `@Self` name the columns that place a row in the resource tree and tie it to a principal. `registerAccessResource()` does the same for a model class your package does not own.

Declare every model whose rows a permission protects. The declaration drives single-object checks, `.accessible()` lists, the ancestor table and the runtime guard.

## How it works

1. The decorators run when the class is defined. `@Parent`, `@Owner` and `@Self` run first and store property metadata for the class. `@AccessResource(type)` then calls `register(model, type)` in the package registry (`registry.ts`).
2. `registerAccessResource(model, type, opts)` calls the same `register()` with the columns as options. A second call with the same arguments is a no-op; with other arguments it throws `AuthzConfigError`.
3. `entryOf(model)` builds the model's `ResourceEntry` on first use and caches it until the registry changes. It walks the class chain base first, so a subclass inherits the entry of its nearest registered ancestor, adds its own `@Parent` columns and may override `@Owner` and `@Self`. The id column is the model's primary key (`@Primary()`).
4. At the authz domain boot, the engine reads `OrmResourceAdapter.types` (every registered type) and `OrmResourceAdapter.permissions()`, which adds `<type>:read`, `<type>:create`, `<type>:update` and `<type>:delete` for each type ([Single-object checks](05-single-object-checks.md)).
5. `AuthzOrmContributor` passes the registered types to the domain as `listTypes`, so boot rule 12 refuses a `list: true` permission on any other type ([the authz guide](../authz/01-check-flow.md#concepts)).
6. `OrmResourceAdapter.relations()` gives the engine one `owner` resolver for each type with an owner column and one `self` resolver for each type with a self column.

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@AccessResource(type)` | class | `type`: a non-empty resource type, not `'$global'` | Registers the class as resource `type`. Several classes may share one type. |
| `@Parent(type, opts?)` | property | `type`: the parent's resource type. `opts.nullable?: boolean` | The column holds the id of the parent resource of `type`. A model may have several `@Parent` columns; a self-reference (`@Parent('folder')` on `Folder`) builds a tree of any depth. One `@Parent` per property. |
| `@Owner(opts?)` | property | `opts.typeColumn?: string`: a column holding the owner's principal type | The `owner` relation: the column holds the owner's principal id. Without `typeColumn` the owner is a `user` principal. One `@Owner` per model. |
| `@Self()` | property | none | The `self` relation: the row is the `user` principal whose id the column holds. One `@Self` per model. |

The column name is the property name. A symbol property throws `AuthzConfigError`.

`@Owner`, `@Self` and `@Parent` without `@AccessResource` (or `registerAccessResource()`) on the class or an ancestor have no effect.

## `registerAccessResource(model, type, opts?)`

| Option | Type | Meaning |
| --- | --- | --- |
| `parents` | `readonly { column: string; type: ResourceType }[]` | The `@Parent` columns. |
| `owner` | `string \| { column: string; typeColumn?: string }` | The `owner` column, alone or with a principal type column. `typeColumn` must differ from `column`. |
| `self` | `string` | The `self` column. |
| `partial` | `boolean` | The table holds only some resources of the type ([below](#a-table-that-holds-only-some-resources-of-a-type)). |

Any other option key throws `AuthzConfigError` (`unknown option '<key>'`).

When a class has both decorators and a registration, they merge. A column declared both ways must name the same parent type, and an owner or self declared both ways must name the same columns; a conflict throws `AuthzConfigError`.

## A table that holds only some resources of a type

By default the tables of a type are its register: an id without a row is an unknown resource, and deleting a row deletes the resource with every grant at it. Set `partial: true` when the table only places some resources of the type under a parent, and the resources themselves live elsewhere. Both `@AccessResource` and `registerAccessResource()` take the option.

```ts sample
import { AccessResource, Parent } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

// Tenants come from another registry; only those that belong to a region have a row here.
@AccessResource('tenant', { partial: true })
@Model('tenant_regions')
export class TenantRegion extends ModelBase<TenantRegion> {
  @Primary()
  public tenant_id!: string;

  @Parent('region')
  public region_id!: string;
}
```

| | Default | `partial: true` |
| --- | --- | --- |
| A check at an id without a row | denied with `unknown_resource` | decided by the grants at the resource and at `$global`; the resource has no parent |
| A child whose `@Parent` column names an id without a row | the link is left out, by a write and by `authz:ancestors-rebuild` | the child keeps the link |
| Inserting a row | links the children that name it | also puts the resource, and everything below it, under the row's parents, and drops the decisions cached at the resource |
| Deleting a row | drops the links to it and forgets every grant at it | takes the resource, and everything below it, out of the row's parents; the links to the resource and its grants stay |

- **Almost any id exists.** authz cannot tell a mistyped id of a partial type from a real one, as for a type no class registers. An id is still unknown (`unknown_resource`) when no key column of the type can hold it (`07` for an integer key), and when the database matches it to a row stored under another spelling (`ACME` for `acme` under a case-insensitive collation, a uuid in the other case).
- **A row the check cannot see is not a missing row.** When the resource has links in the ancestor table and the read returns no row, because a tenant scope or row level security hides it, the resource is unknown, as for any other type. The same holds after a row was deleted by raw SQL, until `authz:ancestors-rebuild` runs. A hidden row is recognised under its exact id only.
- **Rebuild after switching the option on.** While the type was full, links to resources without a row were left out. Run `authz:ancestors-rebuild` once when you add `partial: true` to a type that has children.
- **Deleting the resource itself is the application's job.** Send `scope.forget` for it ([AuthzAdmin](../authz/10-authz-admin.md)); authz-orm sees only the row go.
- **One full class makes the type full.** When several classes share the type, it is partial only while every one of them sets the option. With a full class in the type, deleting a row of the placement table forgets the grants at the resource, even though the full class still has its row.
- **What needs a row still needs one.** `.accessible()` on the model lists the rows of the table, never the resources without one. Without a row, `@Owner`, `@Self` and `@Relation` hold for nobody, and a permission granted under a condition is denied where the condition is checked against the loaded row (`checkAll()`, `@Access`).
- **No soft delete, no archive.** The row is only the resource's place, and a hidden row would keep everything below the resource there. A model with `partial: true` and `@SoftDelete()` or `@Archived()` throws `AuthzConfigError` at the domain boot and at its first use.

## Registry lookups

| Export | Returns |
| --- | --- |
| `entryOf(model)` | The `ResourceEntry` of the model or its nearest registered ancestor, or `undefined`. |
| `classesOf(type)` | The registered classes of `type`, in registration order. |
| `registeredTypes()` | Every registered type, in first-registration order. |
| `typesAbove(type)` | The parent types of `type`'s classes, transitively, nearest first. It never lists `type` itself, even for a self-referencing `@Parent`. |

`ResourceEntry`:

| Member | Type | Meaning |
| --- | --- | --- |
| `registered` | class | The registered class; for a subclass, its nearest registered ancestor. |
| `type` | `ResourceType` | The resource type. |
| `parents` | `readonly ParentEntry[]` | `{ property, column, type, nullable }` per `@Parent` column. |
| `owner` | `{ property, column, typeColumn? }` or absent | The `owner` relation columns. |
| `self` | `{ column }` or absent | The `self` relation column. |
| `idColumn` | `string` | The primary key column. A model without one throws `AuthzConfigError` here. |
| `partial` | `true` or absent | The class sets `partial: true`. |

## Configuration

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `authz.orm.requireHistory` | `boolean` | `false` | Refuse a write of an `@AccessResource` model that no history observer records ([Writes that must reach the history](#writes-that-must-reach-the-history)). |

Declaring resources has no other config keys. The section `authz.orm` keeps only the keys its schema declares: any other key under it (a misspelt `requireHistory`, or a key of the application's own) is removed when the configuration is validated. A misspelt `requireHistory` therefore leaves the check off, and nothing says so: the configuration does not yet log the keys it removes. The permissions resources add still need `list: true` before `.accessible()` or `.withAccess()` uses them ([Access lists](01-access-lists.md#configuration)).

## Writes that must reach the history

Decision replay rebuilds a resource's relations (its `@Parent`, `@Owner` and `@Relation` columns) from the row history `@spinajs/authz-replay` records. A process that writes resource rows without that package, or before the package registered the model, makes changes the history never sees, while the coverage another process recorded says the table is complete. Set `authz.orm.requireHistory` in the configuration every process shares, and such a write fails instead. The key is off by default, and it is read by each process on its own: a process whose configuration lacks it is not checked.

```ts
export default {
  authz: { orm: { requireHistory: true } },
};
```

```ts
// a worker that imports @spinajs/authz-orm but not @spinajs/authz-replay
await Doc.update({ folder_id: 'f2' }).where('id', 'd1');
// rejects with UnrecordedResourceWrite (an AuthzConfigError) before the statement runs:
// authz-orm: an update of Doc (resource 'doc') is not recorded by any history observer, and authz.orm.requireHistory refuses it; …
```

| Write | Judged |
| --- | --- |
| an insert or a delete of the model | always |
| an update, `reparent()`, a relation list's `sync()` | when it writes a `@Parent`, `@Owner` or `@Relation` column, the type column of one, or the primary key; an update of any other column (`@Self`, a soft delete, a restore) passes |
| a model of the type without `@Parent`, on a table where another model of the type declares it | as above, with the declaring model's `@Parent` columns counted as its own ([Ancestor table](06-ancestor-table.md)). Its own `{ changelog: false }` decides, not the declaring model's: it opts the model out, and, as for any model of the type, makes decision replay of the type's relation columns a gap. The refusal message suggests that opt-out, with that consequence; writing the parent columns through the declaring model avoids it |
| a model with `{ changelog: false }`, or without relation columns | never |
| a write past the model: a builder without a model (`driver.insert()`, `driver.update()`, `driver.del()`, `driver.truncate()`), `insertChunked`, `deleteChunked`, `purgeBatch`, `Model.truncate()`, a model builder pointed at the table with `into()`, `in()` or `from()` | as a write of the model would be, a truncate always; a judged one is always refused, whatever history the process has, because no history observer is handed it: `PastModelResourceWriteGuard` throws `UnrecordedResourceWrite` (`… goes past its model Doc, so no history observer records folder_id, owner_id, …`) |
| raw SQL (`driver.schema().raw()`, `RawQuery`), a builder handed to `driver.execute()` directly, a schema builder, a cascade or trigger in the database | never: no write builder reaches the check |
| a model class on the same table that is no access resource in this process | never |

A write passes when a `WriteObserver` with `keepsHistory: true` takes the statement and records every relation and type column of the model: its interest's `columns` minus its `unrecorded` ([Write capture](../orm/25-write-capture.md#an-observer)). An interest without `unrecorded` makes no claim about what it records and counts as recording nothing; an observer that keeps every column it reads sets `unrecorded: []`. The row history observer of `@spinajs/orm-history` sets it on every interest, and `@spinajs/authz-replay` registers every `@AccessResource` model with it. A history that does not record a relation column does not satisfy the key: with `@History({ columns })` that leaves one out, `@History({ exclude })` that names one, or a `@Hidden()` relation column the history masks, every judged write of the model is refused. List every relation and type column in `columns`, exclude none, and give a hidden one `hidden: 'record'`.

The message of the `UnrecordedResourceWrite` says which case it is:

| Case | Message |
| --- | --- |
| no history observer takes the write, also an update that a column-mode history skips because it writes none of the listed columns | `… is not recorded by any history observer …`; it names the model and the resource type, no column, and gives both remedies: import `@spinajs/authz-replay`, or opt the model out with `{ changelog: false }` |
| a history observer takes it but does not record some relation or type columns | `… is kept by a history observer that does not record <columns> …`; it names the model, the resource type and those columns |
| a history observer takes it with no `unrecorded` in its interest | `… is taken by the history observer <class>, which does not say which columns it records …`; it names the observer's class and asks its `interest()` to set `unrecorded` |
| a write past the model (above) | `… goes past its model <Model>, so no history observer records <columns> …`; it names the table, the resource type, the model to write through and every judged column, and gives both ways out: the model in a process that imports `@spinajs/authz-replay`, or raw SQL |

The check runs before the statement is sent and adds no query. `null`, or a value of the key that is no boolean, refuses every judged write; with the key unset or `false` nothing is checked.

The guard is registered when `@spinajs/authz-orm` is imported, so it also runs in a CLI command, a seed or a queue worker that boots no authz domain. Its registration's `when` lists `ResourceHistoryGuard` only for writes of `@AccessResource` models and their subclasses; it reads the registry when the statement runs, so a model registered after a builder was made is still judged. It knows a model as a resource only where the model was registered in that process: prefer the decorator on the class, and when a model is registered with `registerAccessResource()` in another module (the queue's job model, by `@spinajs/authz-queue/jobs`), import that module in every process that writes the model. A run without refusals shows that every model write of a registered resource was recorded in the processes that have the key; it says nothing about the writes in the last two rows of the table.

A write past the model is matched to a resource by its table name, on every connection of the ORM: a same-named table on another connection is refused too. The table of every model the ORM lists is matched, so the own table of a subclass of a resource model is judged like the resource's. A schema set with `database()` is matched too: the table name alone decides. Table names match in any letter case, as SQLite, MSSQL and MySQL with `lower_case_table_names` name one table; on a case-sensitive database this also refuses a write of a table whose name differs from a resource table's only by case. The check cannot see, and lets through unrecorded, raw SQL, a builder handed to `driver.execute()` directly, a write through a view over the table, a model class on the same table that is not registered as a resource, and any write that does not go through this process's ORM. A write past the model issued before the module that declares or registers the table's model was imported passes too, because the registry has no entry for the table yet. A model made a resource by `registerAccessResource()` in a module this process never imported is neither judged nor recorded here: neither guard knows its table, and `@spinajs/authz-replay` does not register it. With this guard, a run without refusals also shows that no judged write past the model reached a registered resource table in the processes that have the key.

With `@spinajs/authz-replay` loaded, a resource model is registered for row history when the ORM is resolved, and a model made a resource later when its first write builder is made. A write issued while `Orm.resolve()` is still running, after its connections exist, comes before that registration. So does a write whose builder was made before `registerAccessResource()` ran for its model and that runs after it. With the key on both are refused; with it off both are missing from the history.

When the application makes its user model an access resource (the subclass `@spinajs/users` lets it register as `RBAC_USER_MODEL`), `create()` inserts the account, and deletes a half-created one, through that class, so both writes are judged and recorded like any resource write. An application that does not want replay to read the account's relations can opt the user model out with `@AccessResource('users', { changelog: false })`.

A migration or seed of the application that writes a resource table through a builder without a model (a data step such as `this.driver.insert().into('docs')`) is refused the same way; write such a step through the model in a process that imports `@spinajs/authz-replay`, or with raw SQL. Schema steps (create, alter, drop, index) are not writes and pass.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Resource registry | module state, not in DI; one per process | `registry.ts` | none | Not replaceable. Declare models with the decorators or `registerAccessResource()`. |
| `AuthzOrmContributor` | `AuthzContributor`, `@Singleton()`, registered when `@spinajs/authz-orm` is imported | `AuthzOrmContributor` | none | Not meant to be replaced. It runs `checkResourceConnections()` and returns `{ listTypes: registeredTypes() }` at every domain boot once the `Orm` is resolved. |
| `ResourceHistoryGuard` | `WriteObserver`, singleton, registered when `@spinajs/authz-orm` is imported | `ResourceHistoryGuard` | none | Not meant to be replaced. With `authz.orm.requireHistory` on it refuses a resource write that no history observer takes with every relation and type column recorded; with it off it takes no statement. |
| `PastModelResourceWriteGuard` | `QueryMiddleware` (order 0), registered when `@spinajs/authz-orm` is imported for inserts, updates, deletes and truncates only, with or without a model (`forQueries({ methods: [INSERT, UPDATE, DELETE, TRUNCATE] })`): it exists for the writes that bypass the model, so it has no model or table filter | `PastModelResourceWriteGuard` | none | Not meant to be replaced. With `authz.orm.requireHistory` on it refuses a write of a resource table that does not go through the table's model; it returns at once for a model's write of its own table. |

## Important behaviour

- **Register before the domain boots.** Decorate at import, or call `registerAccessResource()` in a `Bootstrapper`. The authz contract refuses a type an adapter starts listing after boot: using it throws `AuthzConfigError`.
- **Permission names keep the type's case.** `@AccessResource('task')` adds `task:read`, never `Task:read`. Permissions compare exactly.
- **Several models, one type.** The adapter loads a ref by trying the classes of its type in registration order; the first class with a row of that id wins. The four permissions are added once per type.
- **One type per table.** The domain boot refuses two types whose classes map to one table ([The ancestor table](06-ancestor-table.md#important-behaviour)).
- **The owner is read from the row, never copied.** A check reads the `@Owner` column of the row it loads, so the answer follows the current value. Without `typeColumn` only a `user` principal can be the owner; with it, the principal's type must equal the row's type column too.
- **`self` holds for `user` principals only.**
- **Companions count.** A single-object check holds `owner`, `self` and every `@Relation` for the principal or any of its `companions`, as `.accessible()` and row level security match them, so a list and a check of the same row agree. `ormToIR` marks these relations `companionsHold`, so the policy IR reads them the same way.
- **`nullable` is recorded, not enforced.** `ParentEntry.nullable` is `true` for `@Parent(type, { nullable: true })`. Every reader treats a `NULL` parent column as "no parent" (a root), with or without the flag. <!-- TODO(docs-hook): verify whether authz:ancestors-verify is meant to report NULL parent columns without nullable; the api.ts doc comment says so, the code does not read the flag -->
- **A subclass shares its parent's resource and its key.** A model that extends an `@AccessResource` model is that resource, and every reader (lists, the ancestor table, the changelog, row level security) identifies its rows by one key column. `@Primary()` adds to the inherited key, so a subclass that puts it on another column, such as `TenantDoc extends Doc` with `@Primary() tenant`, would make the `d1` rows of every tenant one resource `doc:d1`. The domain boot refuses such a subclass with `AuthzConfigError`: "model TenantDoc extends @AccessResource model Doc (resource 'doc') and adds tenant to its primary key (id, tenant)". A subclass loaded after the boot gets the same error at its first use, from any query, write or `entryOf()`. Do not add a key column, or make the model one of its own that does not extend the resource, with its own type and a single-column key. A subclass that adds no key column works as its parent does.
- **Bad declarations fail early.** An empty type, `'$global'`, an options value that is not an object, an empty column name, a second `@Owner` or `@Self` on another property, or a second `@Parent` on one property throws `AuthzConfigError` when the class is defined. A conflict between decorators and a registration throws at `registerAccessResource()` or on the model's first use.
- **One copy per process.** Loading `@spinajs/authz-orm` twice (two installs) throws `AuthzConfigError` on the second load: the second registry would leave the ORM's builders unwrapped.
- **`spinajs authz:rls` writes the PostgreSQL row level security of `@AccessResource(type, { rls })` tables** as a migration: its `up` enables and forces row level security and creates one policy per command. Every `rls` model must be on a PostgreSQL or PGlite connection: the connection's driver writes the policies, and on any other driver the command fails and writes no file, for no connection. The policies read the principal from settings that `authz.orm.rls.session: true` sends on those connections only ([Row level security: `applyRls`](02-plan-term-compilers.md#row-level-security-applyrls)). The `down` drops this migration's policies and turns row level security off only when no other policy is left on the table, so other policies, such as tenant isolation policies (the `tenant:rls` command, when installed), stay enforced. A migration file written by an older release turns it off unconditionally: regenerate it with `spinajs authz:rls` before you roll it back. If you have ever rolled such a migration back (`spinajs migrate-down`), run this query on every database; it lists, in every schema, the tables that have policies while row level security or its FORCE is off: `SELECT format('%I.%I', n.nspname, c.relname) AS table_name, c.relrowsecurity, c.relforcerowsecurity FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE NOT (c.relrowsecurity AND c.relforcerowsecurity) AND EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid);`. On each listed table whose policies come from `authz:rls` or tenant isolation, run `ALTER TABLE <table> ENABLE ROW LEVEL SECURITY; ALTER TABLE <table> FORCE ROW LEVEL SECURITY;`.
- **`typesAbove()` follows the registered classes.** It reads the `@Parent` types of each class of a type, then of each class of those types; a type with no registered class adds no types above it. The CLI uses it to load every table a type's ancestors come from.

## Best practices

- Put `@AccessResource` on the model class that owns the table; use `registerAccessResource()` only for a class from another package.
- Name the type after the permission prefix the app already uses, in the same case.
- Declare `@Owner({ typeColumn })` when rows can be created by services, agents or other non-`user` principals; without it those owners never match.
- Keep every `@AccessResource` model on the connection `db.Aliases.authz` names ([The `authz` connection and records](03-authz-connection-and-records.md)).

## Patterns and antipatterns

```ts
// Don't: the owner is declared twice on different columns; registerAccessResource throws AuthzConfigError
@AccessResource('report')
@Model('reports')
class Report extends ModelBase<Report> {
  @Owner() public author_id!: string;
}
registerAccessResource(Report, 'report', { owner: 'created_by' });

// Do: one declaration per relation
@AccessResource('report')
@Model('reports')
class Report extends ModelBase<Report> {
  @Owner() public author_id!: string;
}
```

## Examples

### Protect a new model

Four steps make a new `Invoice` model a protected resource:

1. Decorate the model with `@AccessResource('invoice')`, its parent column with `@Parent`, and its author column with `@Owner()`.
2. Grant roles on `invoice:*` in RBAC, or write ABAC policies ([the authz guide](../authz-rbac/README.md)).
3. Declare `invoice:read` (and every permission a list filters by) `list: true`.
4. Check single rows with `authz().assert()` or `@Access`, and list rows with `.accessible()`.

```ts sample
import { authz, currentPrincipal } from '@spinajs/authz';
import { AccessResource, Owner, Parent } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('invoice')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public id!: number;

  @Parent('project')
  public project_id!: number;

  @Owner()
  public author_id!: string;

  public status!: string;
}

// config: authz: { permissions: { 'invoice:read': { list: true } } }

export async function openInvoices() {
  return await Invoice.where('status', 'open').accessible('invoice:read');
}

export async function approveInvoice(id: number) {
  const invoice = await Invoice.getOrFail(id);
  await authz().assert(currentPrincipal(), 'invoice:update', invoice);
  invoice.status = 'approved';
  await invoice.update();
}
```

### Declare a folder tree with two parents

```ts sample
import { AccessResource, Parent } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('folder')
@Model('folders')
export class Folder extends ModelBase<Folder> {
  @Primary()
  public id!: number;

  // NULL for a top-level folder: any depth of folders above
  @Parent('folder', { nullable: true })
  public parent_id!: number | null;

  // a second chain: the project and everything above it
  @Parent('project')
  public project_id!: number;

  public name!: string;
}
```

A row's ancestors are both chains: its parent folders and the project with its ancestors.

### Protect a model from another package, owned by any principal type

```ts sample
import { registerAccessResource } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('export_jobs')
export class ExportJob extends ModelBase<ExportJob> {
  @Primary()
  public id!: number;

  public project_id!: number;

  public initiator_id!: string;

  public initiator_type!: string;
}

// The owner holds for the principal whose type and id both match the row.
registerAccessResource(ExportJob, 'export', {
  parents: [{ column: 'project_id', type: 'project' }],
  owner: { column: 'initiator_id', typeColumn: 'initiator_type' },
});
```

## Related

- [Single-object checks](05-single-object-checks.md): how the adapter uses the declaration on a check.
- [The ancestor table](06-ancestor-table.md): how `@Parent` columns become ancestor rows.
- [Access lists](01-access-lists.md): `.accessible()` on a declared model.
- [`@spinajs/authz`](../authz/01-check-flow.md#concepts): resources, permissions and relations.
