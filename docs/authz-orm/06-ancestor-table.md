# The ancestor table

`authz_resource_ancestor` is a closure table: one row for every proper ancestor of every resource, with its depth. Checks, `.within()` and the RBAC list term read it, so a grant on a project reaches every folder and task below it with one indexed lookup and no recursion.

authz-orm keeps the table right on every ORM write of an `@AccessResource` model. `reparent()` moves many rows at once, and two CLI commands verify and rebuild the table after writes outside the ORM.

## How it works

`AncestorObserver` is a `WriteObserver` on the [ORM write capture](../orm/25-write-capture.md), registered when `@spinajs/authz-orm` is imported. It never changes a query: the capture reads the rows a write reaches before and after it, once for every observer of the statement (the column changelog shares the same reads), and the observer writes the table in the write's transaction. Its registration's `when` accepts only the writes of `@AccessResource` models and their subclasses (the column changelog's `ColumnChangeObserver` is registered the same way), so the writes of other models neither build nor ask it.

1. `interest(statement)` picks the writes it handles and asks for the primary key and the `@Parent` columns:
   - a delete of any `@AccessResource` model;
   - an insert of a model with a `@Parent` column;
   - an update that writes a `@Parent` column.
   It also takes an insert of a type that others name in `@Parent`, a replace, and a write of a soft-delete or archive column. Other writes pass untouched.
2. A delete, a `@Parent` update and an upsert (insert with ignore, replace or update) must run in a transaction; on PostgreSQL and MySQL a plain insert too. The observer asks for one, so the capture opens one when the caller has none. When none can be opened, `prepare(statement)` fails the write with `AuthzConfigError`.
3. `prepare(statement)` also checks with `requireConnection(AncestorRecord, query.Driver, …)` that the write runs on the connection of `authz_resource_ancestor`. Another connection throws `AuthzConfigError` before any row is read or changed.
4. For an update or a delete, the capture's key select finds the ids the write reaches: the same where statements, as `SYSTEM`, soft-deleted and archived rows included. An upsert's rows are found by its key and unique columns.
5. The statement runs.
6. `observe(write)` updates the table from the rows the capture hands it:
   - **insert**: `rebuildFrom()` writes the ancestors of each row the insert wrote or, for an upsert, updated, and of the rows that already name it. After the commit, those rows are published when the insert created the row they name.
   - **update**: `rebuildFrom()` recomputes each moved row and every resource the table lists below it. After the commit, the rows whose `@Parent` value changed are published ([Publishing a move](#publishing-a-move)).
   - **delete**: the rows that are gone after the statement go to `removeNodes()`, which drops their rows and recomputes everything below them without them. `cleanupDeleted()` then forgets their scopes.
7. The closure itself is `closeOver()`: for each direct parent `p` of a row, `p` at depth 1 and every ancestor of `p` one level deeper. Where two chains meet, the smallest depth wins. A loop in the `@Parent` links throws `AuthzConfigError` (`the @Parent links form a cycle through <type>:<id>`).

### Forgetting a deleted resource

`cleanupDeleted()` deletes everything authz kept at the deleted resource's scope: assignments, links, rules, policies and scope attributes (`forgetScopesInTx()` from `@spinajs/authz`). It runs in the domain `authz.orm.domain` names.

| `authz.admin.backend` | Where the forget runs | After the commit |
| --- | --- | --- |
| `'DbAuthzAdminBackend'` | In the delete's own transaction; the stores bump `authz_version` themselves. | Publishes one change on the `ChangeBus` the domain's service booted with (`authz.bus.service`, else the last registered one) and writes one audit entry per resource (`kind: 'system'`, `reason: 'resource-deleted'`, principal `SYSTEM`). |
| any other (default `'MemoryAuthzAdminBackend'`) | After the commit, in a transaction of that backend, followed by `bumpVersion()`. | The same publish and audit. |

The cleanup's forget resolves the domain's `AuthzService`, so a process that deletes rows boots the domain first and publishes on the bus that boot picked. A delete never publishes on a bus other than the domain's: with two buses registered, or one registered after the boot, the domain's cached decisions about the deleted resource are dropped.

A step that runs after the commit cannot roll the delete back: its failure is logged (`authz-orm: <step> after a committed write failed`) and the delete stands. A rolled-back delete forgets and publishes nothing.

`forgetsInDeleteTransaction()` answers which row of the table applies: `true` when `authz.admin.backend` is `'DbAuthzAdminBackend'`. `@spinajs/tenancy-orm/authz` reads it to warn at the boot when a tenant deletion would leave a late row's grants to the forget after the commit.

```mermaid
sequenceDiagram
  participant App
  participant ORM as DeleteQueryBuilder
  participant Cap as WriteCaptureMiddleware
  participant MW as AncestorObserver
  participant DB as authz connection
  participant Admin as AuthzAdmin stores
  participant Bus as ChangeBus and audit
  App->>ORM: Project.destroy().where('id', 3)
  ORM->>DB: BEGIN (the observer asked for a transaction)
  ORM->>Cap: beforeQueryExecution
  Cap->>MW: prepare(): transaction and connection checks
  Cap->>DB: SELECT id as SYSTEM: keys [3], then the rows by key
  ORM->>DB: DELETE FROM projects WHERE id = 3
  ORM->>Cap: afterQueryExecution: project:3 is gone
  Cap->>MW: observe()
  MW->>DB: removeNodes(): drop project:3 rows, recompute the subtree
  MW->>Admin: forgetScopesInTx (DbAuthzAdminBackend: same transaction)
  ORM->>DB: COMMIT
  MW->>Bus: after commit: publish change, audit resource-deleted
```

### Publishing a move

A cached decision carries a `scope:` tag for its resource and for each of the resource's ancestors, and a type-level decision carries `scope:*` ([caching](../authz/06-caching-and-change-propagation.md)). When a write that changed the `@Parent` value of existing rows commits, the observer publishes one change. It goes on the `ChangeBus` of the domain `authz.orm.domain` names, the bus its service booted with. It holds `scope:<type>:<id>` for each moved row, or `*` past 1000 rows, and its actor is `SYSTEM`.

```ts
await reparent(Project, ['p1'], 'org-2');
// after the commit: { domain: 'root', tags: ['scope:project:p1'], actor: SYSTEM }
```

| Write | Published |
| --- | --- |
| `Model.update({ parent_id }).where(...)`, `reparent()` | one change naming the rows whose value changed; rows that already had the new value, and a statement that reaches no row, publish nothing |
| `row.parent_id = x; await row.update()`, a `@BelongsTo` relation's `set()` | the row, when the value changed; an unchanged value writes no statement at all |
| An upsert (`InsertOrUpdate`, `onDuplicate().update()`, `orReplace()`) | the rows it updated under another parent, and the existing rows that name a row it created as their parent. When the capture could not read its rows (see "Important behaviour"), every primary key it names, moved or not, and every existing row that names one of them |
| A plain insert | the existing rows that already name an inserted row as their parent (children written before it, or a parent deleted and inserted again): their ancestors change with it. An insert that no row names publishes nothing |
| A soft delete, an archive or their undo (`destroy()` of a `@SoftDelete` model, `archive()` of an `@Archived` one, an update of either column, an upsert that updates either column or replaces the row) | the rows that existed before the write and whose visibility changed; a row an upsert inserts publishes nothing, as a plain insert. When the capture could not read an upsert's rows, or the write reached a row whose key has no key text (a `REAL`, a date), every decision of the domain (`*`): the row it reached may be one it does not name |
| Raw SQL, `driver.update()` (no model), `rebuildFrom()` in your own transaction | nothing: the write capture does not see them |
| `authz:ancestors-rebuild` | after each type's commit, one change naming every resource whose rows it added, deleted or gave another depth (`*` past 1000 resources of that type: the cut applies per type, not per run); a type whose rows were already right publishes nothing |

A row counts as moved when its parent value reads as different text before and after the write, the text the table stores. The rows come from the capture's own reads, so publishing adds no query.

A soft delete, an archive and their undo of an `@AccessResource` row (an update of its `@SoftDelete` or `@Archived` column) publish the same change for that row when the row's visibility changes: authz stops finding a soft-deleted or archived row and finds it again once neither column is set, so decisions cached either way are dropped. Archiving a soft-deleted row publishes nothing: authz did not find it before either. Such a write needs no transaction; the change goes out after its commit, or at once outside one. A write of either column which names no parent column is captured only for this: the write capture reads the rows it reaches before and after it, also for `archive()`, which writes the whole row, and the observer publishes only when a row's visibility changed. An instance `row.update()` writes a column only when it changed. An upsert (`InsertOrUpdate`, `onDuplicate().update()`) is captured for this when its update list names either column or a raw expression, and an `orReplace()` insert always, since it rewrites the whole row; an instance `insert(InsertBehaviour.InsertOrUpdate)` updates every column it writes, so one that writes `null` to the `@SoftDelete` column restores a soft-deleted row and publishes it. An `orIgnore()` insert changes no existing row and publishes nothing.

What a move costs. Every process that hears the change drops:

- every cached decision on a moved row and on every resource below it, at any depth;
- every cached type-level decision of the domain and of its child domains;
- past 1000 moved rows in one write (or 1000 keys of an upsert the capture could not read), and for an upsert the capture could not read that writes the `@SoftDelete` or `@Archived` column, every cached decision of the domain and of its child domains.

Decisions on resources outside the moved subtrees stay. A bulk move of N rows is one message with N tags (one with `*` past 1000), so moving many rows with one statement or `reparent()` costs one publish; a loop of single-row updates costs one per statement.

A rolled-back write publishes nothing, also one rolled back to a savepoint. Inside a caller's transaction each write publishes its own change after the outermost commit. With the default `InProcessChangeBus` only the writing process hears it; other processes need a cross-process bus.

A failed publish is logged (`authz-orm: publishing the move after a committed write failed`) and the write stands. Like a process that stops between the commit and the publish, it leaves the decisions it should have dropped cached until `authz.cache.ttlSeconds`, in the writing process too, as for an `AuthzAdmin` batch whose publish fails. A move does not boot the domain: before the domain's service has booted (a worker that moves rows and never checks access), the move publishes on the bus the boot would pick (`authz.bus.service`, else the last registered one). When `authz.bus.service` names no registered bus, each moving statement logs that error once, whatever the number of rows.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authz.orm.domain` | `string` | `'root'` | a domain name | The domain whose stores a delete cleans, whose `ChangeBus` and audit it uses, and for which a move is published. |
| `authz.admin.backend` | `string` | `'MemoryAuthzAdminBackend'` | the class name of a registered `AuthzAdminBackend` | Read to decide where the forget of a delete runs. Owned by `@spinajs/authz` ([AuthzAdmin](../authz/10-authz-admin.md)). |

The CLI commands come from the package config `system.dirs.cli`, which points at `node_modules/@spinajs/authz-orm/lib/cli/commands` ([command discovery](../cli/05-command-discovery.md)). The CLI resolves only the command, so a command resolves the `Orm` before it reads. Listing the commands registers no model: a command imports the records it works on when it runs, before it resolves the `Orm`, so `migrate-up` checks the authz-orm tables only in an app that imports the package. The boot fails while a migration is pending or failed: run [`npx spinajs migrate-up`](../orm/31-running-migrations.md#deploying-migrations) first.

## Schema

The table and its migration `AuthzResourceAncestor_2026_10_14_00_00_00`, and the lock table with its migration `AuthzResourceLock_2026_11_30_00_00_00`, are described in [The `authz` connection and records](03-authz-connection-and-records.md#authz_resource_ancestor).

On MySQL `resource_id` and `ancestor_id` use a binary collation (migration
`AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00`): `utf8mb4_0900_bin` where the server has it (MySQL 8),
`utf8mb4_bin` otherwise (MySQL 5.7 and MariaDB, where trailing blanks keep comparing equal, as under their default
collations). So `doc:abc` and `doc:ABC` are two resources with their own ancestors, as on PostgreSQL and SQLite.
Before, MySQL's default collation made them one key: the second resource's rows were refused and a read for one found
the other's ancestors. The migration runs one `ALTER TABLE … MODIFY` per column, and each copies the table: MySQL holds
a shared lock for the whole copy (writes wait, reads go on) and an exclusive metadata lock at its start and end, behind
which later reads queue while a long transaction holds the table; run the migration outside peak hours (a 1M-row table:
tens of seconds to minutes per column, an estimate). On a server without `utf8mb4_0900_bin`, before it changes
anything, it checks the primary key and stops with an error that lists every pair of rows that would become one (ids
that differ only by trailing blanks; rename or delete one of each and migrate again). `down` stops the same way once
ids that differ only by case or accents both exist. After the migration, run `authz:ancestors-rebuild` once, so that the
rows refused before it are written. `authz_resource_lock.resource_id` keeps the table's collation: two spellings of one id
share a lock row, which only makes their writes wait for each other.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `AncestorObserver` | `WriteObserver`, registered by `@Injectable(WriteObserver, { when })` on import for the writes of `@AccessResource` models, before `ColumnChangeObserver` | `AncestorObserver` | none | Not meant to be replaced. Writes outside the ORM need `authz:ancestors-rebuild`. |
| `reparent(model, ids, newParentId, column?)` | exported function | | | Bulk move through the ORM. |
| `rebuildFrom(driver, roots)`, `rebuildNodes(driver, nodes, gone?)`, `removeNodes(driver, deleted)` | exported functions | | | Recompute rows inside your own transaction, after a write the write capture cannot see: `roots` from their `@Parent` columns, the rows below them (on PostgreSQL and MySQL) from their depth-1 rows. Name every row whose `@Parent` column changed as a root. |
| `readAncestors(refs)` | exported function | | | The table rows of each ref, keyed by `resourceKey`, nearest first. |
| `AncestorRecord`, `AUTHZ_RESOURCE_ANCESTOR_TABLE`, `AncestorRow` | ORM model, constant, row type | | | Read the table. Write it only through the functions above. |

## Commands

| Command | Does |
| --- | --- |
| `authz:ancestors-verify [type]` | Recomputes the expected rows from the `@Parent` columns and compares them with the table. Prints `missing`, `extra` and `depth` lines (at most 50 per type, then `… and N more`), one summary line per type, and sets exit code 1 on any difference. Without `type` it checks every registered type and every type the table lists. |
| `authz:ancestors-rebuild [type] [--prune] [--allow-empty]` | Rewrites the rows of each type from the `@Parent` columns: one transaction per type locks the tables it reads, reads the columns, deletes its rows and inserts the expected ones (see "A rebuild locks out writers, not readers"). After each type's commit it publishes the resources whose rows changed ([Publishing a move](#publishing-a-move)). Prints `<type>: <n> rows`. Without `type` it rebuilds every registered type. It first checks every type: when rows link to an ancestor type that no `@Parent` of the type names in this process (a parent declared by a module the CLI did not load), it rewrites nothing, prints the types and exits with code 1. `--prune` deletes those links; with a type no model declares, it deletes that type's rows. A type for which the rebuild computed no link while the table holds rows of it is refused (exit code 1, nothing of it changed): a read that sees no row would delete them all. `--allow-empty` deletes them. |

A write keeps the same rule. When an insert, an update of a `@Parent` column, a delete or an upsert of an
`@AccessResource` row would rewrite rows (the row's own, and those the table lists below it) that link to an ancestor
type no `@Parent` names in the running process, the write fails with `AuthzConfigError` and rolls back. Import every
module that declares parents (for tenants: `@spinajs/tenancy-orm/authz`) in every process that writes such rows.
`authz:ancestors-verify` prints the same line next to the extra rows of such a type.

A module can add parents no decorator declares: `registerParentSource((model) => [...])` makes every entry built from
then on carry the parents the source derives for its class (`@spinajs/tenancy-orm/authz` derives the tenant column).
A derived parent on a column that is a `@Parent` of another type fails when the entry is read. A derived parent carries
`derived: true` and declares nothing: a class whose only parents are derived writes and rebuilds the links of its table by
the parents, declared and derived, of the class of its type on that table that declares them, with its own derived ones
beside them. Every class of the type on the table takes the parents derived for any class there, whichever registered
first. A change of a parent column is logged, and named in the policy, under the class whose name sorts first among the
classes of the table whose own entry has the column, so the policy hash does not depend on registration order. Classes
of the table that declare different `@Parent` columns fail the domain boot (see below). A derived
parent on a column another class of the table declares or derives as a parent of another type fails when a class of the
table writes or the table is read. The source is known only in a process that loaded the module, which is why
`authz:ancestors-rebuild` refuses to drop links it cannot see.

`typesAbove(type, { required: true })` follows NOT NULL parents only, declared and derived: the types a row of `type`
cannot exist without (`authz.rbac.setsWithin` reads it). `@spinajs/authz-orm/entries` exports `classesOf`, `entryOf`,
`registeredTypes` and `typesAbove` without what the main entry registers at import (the adapter, the ancestor
migration, the query middleware, the write observers, the contributor), for packages that only read the entries.

Both run as `SYSTEM`. A `type` with no `@AccessResource` model fails with `no @AccessResource model has type '<type>'` and exit code 1, except for `authz:ancestors-rebuild <type> --prune`. Both read whole tables: every table of the type and of every type above it (`typesAbove()`).

## Important behaviour

- **A plain insert joins the caller's transaction, if any.** On PostgreSQL and MySQL an insert without one gets a transaction of its own. On engines without row locks a plain insert outside a transaction writes its ancestor rows after the insert, as a separate statement.
- **An insert that reports no ids leaves rows missing.** When the connection reports no keys for the inserted rows (a multi-row insert without `RETURNING` on MSSQL or SQLite, for one), the rows get no ancestors. The observer logs one warning per model. Until `authz:ancestors-rebuild` runs, no role held at a parent, a deny role included, reaches those rows.
- **An upsert the capture cannot key rebuilds only the keys it supplies.** When the capture cannot find an upsert's rows (a unique index over several columns or with an expression or prefix part, a conflict value that is not a string or an integer), the observer warns and rebuilds the rows whose primary keys the upsert supplies. A row it moved to another `@Parent` through another unique key, without naming its primary key, keeps its old ancestors: grants on the old parent still reach it until `authz:ancestors-rebuild` runs. Supply the primary key in such upserts.
- **A replace deletes like a delete.** A row an `orReplace` insert deletes through a unique column is dropped from the table and its scopes are forgotten (in the statement's transaction with `DbAuthzAdminBackend`, after its commit otherwise), and the change is published, so a reused id inherits nothing. A replace that rewrites a row under its own key deletes nothing: the row keeps its grants. This holds for every resource type, also one that names no `@Parent` and that no `@Parent` names: its replaces are captured for this and run in a transaction. 
- **A replace whose rows the capture cannot read is refused.** When the capture cannot read a replace's rows (the table has a unique index over several columns or with an expression or prefix part, a value has no key text, or the connection did not report the keys of rows the values do not name, see above), it cannot tell which row the replace deleted, so it could not forget that row's scopes, and a row created later with the same id would hold them. Such an `orReplace` insert of any resource type throws `AuthzConfigError` (`authz-orm: an orReplace() of <Model> whose rows the write capture cannot read would keep the grants of the row it deletes; replace through the primary key or a single-column unique key, or delete and insert`) after the statement, in the transaction the observer asked for, so the statement rolls back. Inside a transaction of your own the statement has run in it: let the error reach `transaction()`. The refusal does not depend on who writes: `runAs(SYSTEM)` is refused too (insert builders have no `.unscoped()`). On a table whose unique keys are single columns, supply the primary key (and the unique columns) as strings or integers in the values. On a table with a unique index over several columns every replace is refused: update the row in place (`onDuplicate(...).update(...)`, which deletes nothing), or delete it and insert the new one.
- **`db.WriteCapture.MaxRows` applies.** When it is set, a delete, a @Parent update or a write of the @SoftDelete or @Archived column of an access resource (an upsert that updates either column or replaces the row included) that reaches more rows is refused with WriteCaptureLimitExceeded, and so is an insert of more rows of a type that declares @Parent or that a @Parent column names, and an `orReplace` insert of more rows of any resource type.
- **An update that leaves `@Parent` columns and the `@SoftDelete` and `@Archived` columns alone does nothing.** It needs no transaction and reads nothing.
- **Deletes see soft-deleted and archived rows.** The capture's key select adds `withDeleted()` and `withArchived()`, so a hard delete of a soft-deleted row still cleans up.
- **The model needs a single-column primary key.** The capture refuses a write of a model with a composite key, and the domain boot refuses such an `@AccessResource` model.
- **One resource type per table.** A write keeps the links of the written model's type only, and a rebuild reads a table once per type, so two types on one table cannot both be right. The domain boot refuses two `@AccessResource` types whose classes map to one table, with an `AuthzConfigError` that names both classes, both types and the table. Several classes of one type on one table, a subclass on its parent's table among them, boot; so does one type over several tables. Table names are compared without case. A class registered after its domain booted, or an unregistered subclass mapped to another type's table, is refused at its first use: from then on every query and write of both types on that table throws this error, until the process restarts without it. The `authz:ancestors-*` commands refuse such a registry too. A view over a resource table, or a model of no resource type on it, is not seen: map every model that writes a resource table to that table's type.
- **A deleted id reused later inherits nothing.** Its assignments, links, rules, policies and scope attributes are gone with the row. Links are the exception: a row created later with that id inherits the children whose @Parent column still names it (see "Links follow the rows that exist" below).
- **A delete that reaches a row whose key the capture cannot read is refused.** The write capture names a row by the text of its primary key (a string, a safe integer, a bigint), or, for a key stored without text, by its model value through the column's converter when that converts back exactly: a `@Uuid()` key's 16 bytes are named by the dashed uuid, the id its grants use, so a `@Uuid()` resource is deleted, replaced and soft-deleted like any other and its grants are forgotten. A row whose key has no text either way (a `REAL` such as `1.5`, a date, bytes without such a converter, an integer above JavaScript's safe range that the driver returns as a rounded number) is only counted (`keylessRows`), so its scopes could not be forgotten and a row created later with the same id would hold them. Such a delete of any resource type, and an `orReplace` insert that deletes such a row through a unique column, throws `AuthzConfigError` (`authz-orm: a delete of <Model> reaches rows whose key the write capture cannot read, so the grants of the rows it deletes could not be forgotten; give the rows of an access resource string, integer or @Uuid() keys`; `an orReplace() of <Model>` for a replace) after the statement, in the transaction the observer asked for, so the statement rolls back. A where-delete that reaches one such row among others is refused as a whole, a hard delete of a soft-deleted row too, and `runAs(SYSTEM)` and `.unscoped()` as well. A soft delete, an archive or their undo that reaches such a row deletes nothing, so it is not refused: the row keeps its grants as any soft-deleted row does, and every cached decision of the domain is dropped (`*`). Give the rows of an access resource text or integer keys. With a `@Uuid()` key, roles and denies held at a parent do not reach the row ([Declaring access resources](04-access-resources.md#important-behaviour)).
- **Do not change the primary key of an access resource.** Its grants stay on the old id. Insert a new row and delete the old one.
- **A parent type with row level security.** Write under a parent as a user who can see that parent, or as `SYSTEM`. Otherwise the row gets no link to it.
- **A `NULL` parent column is a root.** The row gets no rows for that chain.
- **Raw SQL is not tracked.** Imports, raw SQL, builders from `driver.insert()`, `driver.update()` or `driver.del()` (no model), `truncate()` (it keeps the grants of every row it removes, whatever the key) and database triggers bypass the write capture. Run `authz:ancestors-rebuild` afterwards, or call `rebuildFrom()` in the same transaction. On PostgreSQL and MySQL a descendant whose parent column was changed by raw SQL keeps the parents the table holds for it when an ancestor above it moves; `authz:ancestors-verify` reports it and `authz:ancestors-rebuild` repairs it.
- **A write through a class without `@Parent` keeps the table's links.** When two classes of one type map to one table and only one of them declares `@Parent`, an insert, update or delete through the other keeps the links by the parents of the class that declares them, as a rebuild reads the table. A class of the type on a table of its own has no parents and writes no links. A derived parent (the tenant column) is not a declared one: a class with only derived parents takes the parents, declared and derived, of the class of its type on that table that declares them, with its own derived ones beside them, and the rebuild and the column changelog read the table the same way whichever class registered first: a parent derived for one class of the table is a parent of every class there. Every `@Parent` column a class of the table declares must be a parent of the same type of every other class of the type there that declares `@Parent`, declared or derived. Otherwise the domain boot and the package's CLI commands refuse the registry with `AuthzConfigError` naming two of the classes (`<Model> (resource '<type>'): <ClassA> declares @Parent <column> ('<type>') and <ClassB> has no parent on that column on one table; declare the same @Parent columns on every class of the type that maps to it, or register a ParentSource that derives the column (is its module imported?)`, or `has it as '<type>'`). A process that does not import the module of a `ParentSource` the table relies on is refused the same way. A model without a primary key does not fail the boot, as for the key checks. A class registered after the boot is refused at its first use: every write through a class of the table, `authz:ancestors-rebuild`, `authz:ancestors-verify` and `authz:compile` throw. So is an unregistered subclass that declares a `@Parent` the registered classes of its table do not have, also when none of them declares `@Parent`, and one that declares a `@Parent` and maps a table no registered class of its type maps (register it): the rebuild reads registered classes only and would drop its links. A rebuild reads the table by one of the declaring classes, so a parent only another one has would be linked by its writes only. Declare the same `@Parent` columns on every class of the type that maps to the table. The column changelog (`ColumnChangeObserver`) records the parent columns of such a write by the same rule, so [decision replay](10-decision-replay.md) reads the move. The policy IR (`ormToIR`) takes the parent relations of such a class by the same rule, and names each parent column after the class whose name sorts first among the classes of the table whose own entry has it (which can be the class without `@Parent`, for a derived column), so the fragments of the classes of one table agree on `parent` and a derived tenant parent on the class without `@Parent` does not replace the declared parents in the compiled policy. It does not borrow `@Owner` or `@Relation` columns: a write through a class that does not declare them leaves their changes out of the changelog. Write those columns only through the class that declares them. Two classes of one type that declare the same `@Owner` or `@Relation` column on one table conflict in the policy IR (a warning at compile), which keeps one of them; decision replay still reads the changes written through either, as one column of the table.
- **A rebuild locks out writers, not readers.** Each type's transaction first locks the tables it reads against writes: the class tables of the type and of every type above it, in name order, then `authz_resource_lock` (PostgreSQL and MySQL), then `authz_resource_ancestor`. Only then does it check the type for undeclared links again and read the `@Parent` columns. Until it commits, every insert, update and delete of those resource tables waits, and so does every write of the ancestor table, of any type. The waiting write then runs on the rebuilt rows. On PostgreSQL and MySQL an authorization check never waits: it reads the type's old rows or its new ones, never a mix. On SQLite in one process, and on MSSQL, it does wait (below).
  - PostgreSQL: `SHARE` on the resource tables and `SHARE ROW EXCLUSIVE` on `authz_resource_ancestor`, which only one session holds at a time: a second rebuild waits for the first for at most 5 s, then fails with the lock-timeout error below and changes nothing. Run one rebuild at a time. MySQL: `SELECT COUNT(*) … FOR UPDATE` on each table. Plain reads go on; locking reads (`FOR SHARE`, `FOR UPDATE`) of those tables wait. SQLite: the rebuild takes the database's write lock. In one process every statement outside the transaction waits until it ends, reads included, as for any transaction. MSSQL: a shared table lock (`TABLOCK, HOLDLOCK`) on each table. Two rebuilds at once can deadlock there, so run one at a time. Readers wait for the rows the rebuild deleted, and for the whole table once SQL Server escalates the DELETE to a table lock (about 5,000 rows), unless the database has `READ_COMMITTED_SNAPSHOT` on. None of the MSSQL behaviour is tested.
  - A write waits as long as the type's transaction lasts: in the package's tests 0.3 to 0.9 s for 5,000 links on a quiet machine, and 3.2 to 3.7 s at 50,000 links on all three tested databases; several times longer on a loaded server. Readers stayed fast meanwhile: the slowest read at 50,000 links took 594 ms on PostgreSQL and 420 ms on MySQL. A write with a lock timeout of its own (`lock_timeout` on PostgreSQL, `innodb_lock_wait_timeout` on MySQL, 50 s by default, the busy timeout on SQLite) fails with that error instead.
  - The rebuild itself first waits for the transactions already writing those tables, and writes that arrive meanwhile queue behind it, for at most 5 s on PostgreSQL: a rebuild that cannot lock its tables within 5 s fails that type with `could not lock the tables of the rebuild within 5 s: a transaction is writing them, or another rebuild is running` and stops: the types rebuilt before it stay rebuilt, it and the ones after it are unchanged; run it again. Its DELETE fails the same way when an application holds `FOR UPDATE` or `FOR SHARE` on ancestor rows of the type for longer than 5 s. On MySQL writes do not queue behind a waiting rebuild, and the rebuild itself waits up to `innodb_lock_wait_timeout`.
  - A rebuild can deadlock with an application transaction that started before it. On PostgreSQL, with one that writes two of the locked resource tables in the other order (a child table whose name sorts before its parent's, written after the parent). The database ends the session whose `deadlock_timeout` (1 s by default) expires first: the rebuild when the application's second write follows at once, the application's request when it comes later. On MySQL also with one that writes rows of `authz_resource_ancestor` twice, through two inserts or moves of any `@AccessResource` model, of any type: the rebuild locks that whole table row by row. InnoDB ends the lighter transaction, usually the rebuild. A rebuild that ends this way exits with code 1 and rewrote nothing of that type: run it again. An application request that ends this way gets a deadlock error and can be retried.
- **Concurrent writes of one subtree wait for each other.** A write that moves or deletes a resource, and a write that inserts under it, lock rows of authz_resource_lock (never your rows) until their transaction ends, so they run one after the other; an insert that takes these locks always runs in a transaction. A write also takes a shared lock on every ancestor of the rows it writes, re-reading the chain until no new ancestor appears; a chain that still changes after 8 rounds fails the write with ConcurrencyConflict (`the ancestors of … kept changing while a write locked them; retry the write`). On PostgreSQL and MySQL a row inserted or moved under a resource that another transaction moves or deletes, at any level above it, gets the right ancestors, and so does a resource moved under a parent that another transaction is inserting. Each write runs one or two statements more per level of the tree above it. A write under a resource whose ancestor above its parent is being moved at the same moment can end in a deadlock error (PostgreSQL usually fails the move, MySQL the other write): retry the request; nothing is left half-written. A write waits as long as the other transaction stays open (on MySQL at most innodb_lock_wait_timeout per try; the ORM retries a statement that ends with that timeout, error 1205). Known limit on MySQL, where a transaction reads from the REPEATABLE READ snapshot its first read opened: an insert inside a transaction that read before it keeps a link to its parent's id only when the parent is deleted at that moment, and stays without links when another transaction inserts its parent at that moment; a move inside such a transaction under a parent another transaction is inserting leaves the moved row, and every row below it, without links above it. Each leaves a resource denied rather than allowed: authz:ancestors-verify reports it and authz:ancestors-rebuild repairs it. In such transactions do the reads after the writes. Two transactions that both move the same rows can end in a deadlock error: retry the request. MSSQL is not protected (no row locks in the builder), and SQLite needs no locks (one writer). Lock rows are created on demand and kept; authz:ancestors-rebuild deletes those whose id has no row and that no @Parent column names.
- **A rebuild reaches only the processes on its bus.** The rebuild publishes the resources whose rows it changed on the domain's `ChangeBus`. With the default `InProcessChangeBus` only the CLI process hears it: an application process keeps a decision cached before the rebuild for up to `authz.cache.ttlSeconds`. Use a cross-process bus (`QueueChangeBus`), or wait that long before you rely on a link the rebuild removed. A failed publish is logged as for a move (`publishing the move`) and the rebuild stands.
- **A rebuild that reads nothing deletes nothing.** When a type's reads find no `@Parent` link while `authz_resource_ancestor` holds rows of the type, the rebuild refuses the type with exit code 1 and changes nothing of it; the types before it stay rebuilt. This catches a read that sees no row: on PostgreSQL with row level security as a role the policies show no row, or a connection to another database. A read that sees part of the rows is not caught: run the rebuild as a role that sees every row. When the type really has no links any more (every row lost its parent), run it again with `--allow-empty`.
- **Links follow the rows that exist.** A write and a rebuild link a resource to a parent only while a row of the parent's type has that id (soft-deleted and archived rows count); a parent type no model of the process registers is linked as written. Deleting a parent drops its children's links to it. Inserting a row links every resource whose @Parent column already names its id, so a child written before its parent, in the same transaction or not, gets its links when the parent arrives, and a write and authz:ancestors-rebuild leave the same table. The same holds for a reused id: a row created later with the id of a deleted parent inherits, through a write or a rebuild alike, the children whose column still names that id. Clear or move the children when you delete a parent (a foreign key with ON DELETE SET NULL or CASCADE does it), and do not reuse resource ids. Each insert of a type that a @Parent column names runs one more select per such column: index those columns. Such a type without a @Parent of its own was not captured before: its inserts now also take the write capture's key read, db.WriteCapture.MaxRows applies to them, and its upserts run in a transaction. A parent and a child that names it, inserted by two transactions that overlap, wait for each other (see "Concurrent writes of one subtree wait for each other"); on MySQL a child inserted inside a transaction that read before it can still stay without links: authz:ancestors-verify reports the child missing and authz:ancestors-rebuild adds the links.
- **Ids are stored as text.** Text and integer keys share one table; `resource_id` and `ancestor_id` are `varchar(64)`. A `@Uuid()` key gets no rows here ([Use text or integer keys](04-access-resources.md#important-behaviour)).

## Best practices

- Run `authz:ancestors-verify` in CI or after a deployment that imported data; it exits with code 1 on drift.
- Move many rows with `reparent()`, not a loop of updates: it is one statement and one subtree recompute.
- Use `DbAuthzAdminBackend` in production, so a delete and its forget commit together.
- Check the new parent before a move ([Single-object checks](05-single-object-checks.md#important-behaviour)); the middleware keeps the table right but authorizes nothing.

## Patterns and antipatterns

```ts
// Don't: a builder without a model bypasses the middleware, so the moved folders keep their old ancestors
await driver.update().in('folders').update({ parent_id: archiveId }).whereIn('id', ids);

// Do: the ORM update runs the middleware, which recomputes every moved subtree in one transaction
await reparent(Folder, ids, archiveId, 'parent_id');
```

## Examples

### Move folders under an archive folder

```ts sample
import { AccessResource, Parent, reparent } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('folder')
@Model('folders')
export class Folder extends ModelBase<Folder> {
  @Primary()
  public id!: number;

  @Parent('folder', { nullable: true })
  public parent_id!: number | null;

  @Parent('project')
  public project_id!: number;
}

export async function archiveFolders(ids: number[], archiveId: number): Promise<number> {
  // two @Parent columns: name the one to write
  return await reparent(Folder, ids, archiveId, 'parent_id');
}
```

`reparent()` resolves with the number of rows changed. A model with exactly one `@Parent` column needs no `column`; a model with several throws `AuthzConfigError` without it.

### Check and repair the table after an import

```sh
npx spinajs authz:ancestors-verify task
npx spinajs authz:ancestors-rebuild task
```

The `spinajs` bin comes from `@spinajs/cli` ([Running the CLI](../cli/01-running-the-cli.md)).

## Related

- [The `authz` connection and records](03-authz-connection-and-records.md): the table's schema and connection.
- [Declaring access resources](04-access-resources.md): the `@Parent` columns the table follows.
- [Access lists](01-access-lists.md): `.within()` reads the table.
- [`@spinajs/authz-rbac` list filter term](../authz-rbac/01-list-filter-term.md): the RBAC term joins it.
- [`@spinajs/orm` transactions](../orm/08-transactions.md): how the ORM opens the transaction the middleware asks for.
