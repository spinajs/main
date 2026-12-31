# The `authz` connection and records

authz-orm keeps the ancestor table, the scope attribute tables and the changelog tables on the ORM connection alias `authz`, the alias every authz table uses. It reads and writes them only through ORM models (records), so one config key, `db.Aliases.authz`, picks their database, and the ORM handles each dialect.

## How it works

1. authz-orm's package config (`config/db.ts`) sets `db.Aliases.authz: 'default'`. Package config merges before the app's, so an app's `db.Aliases.authz` wins.
2. `Orm.resolve()` stores the named connection under the extra name `authz` ([`@spinajs/orm` connections](../orm/01-connections.md)). The records `AncestorRecord`, `ScopeAttributeRecord`, `ScopeAttributeVersionRecord`, `ChangeLogRecord`, `HorizonRecord`, `LostRecord` and `PolicyVersionRecord` carry `@Connection('authz')` (`AUTHZ_CONNECTION` from `@spinajs/authz`), and the migrations `AuthzResourceAncestor_2026_10_14_00_00_00`, `AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00`, `AuthzResourceLock_2026_11_30_00_00_00`, `AuthzScopeAttribute_2026_10_02_00_00_00`, `AuthzScopeAttributeKey_2026_11_25_00_00_00`, `AuthzChangeLog_2026_11_04_00_00_00` and `AuthzChangeLogHorizon_2026_11_06_00_00_00` run there.
3. At every domain boot, `AuthzOrmContributor` runs `checkResourceConnections(orm)`. It fails with `AuthzConfigError` when no connection answers to `authz`, or when an `@AccessResource` model uses another connection. The list filter joins the resource table with `authz_assignment` and `authz_resource_ancestor`, so they must share one database.
4. On a write of an `@AccessResource` model, `AncestorObserver` checks that the statement's connection is the one `AncestorRecord` lives on, before it touches a row. It then reads and writes `authz_resource_ancestor` through `AncestorRecord` in the statement's transaction.
5. `authz:ancestors-verify` and `authz:ancestors-rebuild` take the connection of the type's first registered model, which must be the record's; a type without a model uses the record's connection.
6. `DbScopeAttributeStore` injects the `Orm` when DI builds it: register the class, and resolving the store boots the ORM. A store built with `new` gets no `Orm`: resolve it before its first read. A write runs only inside the `AuthzAdmin` transaction on the `authz` connection.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Aliases.authz` | `string` | `'default'` (authz-orm package config) | a connection `Name` from `db.Connections` | The database of every authz table: `authz_resource_ancestor`, `authz_resource_lock`, `authz_scope_attribute`, `authz_scope_attribute_version`, `authz_change_log`, `authz_change_log_horizon`, `authz_change_log_lost`, `authz_policy_version`, and the RBAC and ABAC tables. It must also hold the `@AccessResource` tables. |

`db.Aliases.authz` is the only key that moves these tables. No package reads `authz.rbac.connection` or `authz.admin.connection`; such a key is ignored.

```ts
export default {
  db: {
    Connections: [{ Name: 'main', Driver: 'orm-driver-postgres', Database: 'app' }],
    Aliases: { authz: 'main' },
  },
};
```

## Schema

### `authz_resource_ancestor`

Migration `AuthzResourceAncestor_2026_10_14_00_00_00` creates it, `AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00` gives `resource_id` and `ancestor_id` a binary collation on MySQL ([details](06-ancestor-table.md#schema)); record `AncestorRecord`. One row per proper ancestor of a resource: no self row, no `$global` row. Index `authz_resource_ancestor_up` on `(ancestor_type, ancestor_id)`.

| Column | Type | Meaning |
| --- | --- | --- |
| `resource_type` | varchar(64), PK | The resource's type. |
| `resource_id` | varchar(64), PK | The resource's id as text (`''` allowed). |
| `ancestor_type` | varchar(64), PK | The ancestor's type. |
| `ancestor_id` | varchar(64), PK | The ancestor's id as text. |
| `depth` | int | 1 for the direct parent. |

### `authz_resource_lock`

Migration `AuthzResourceLock_2026_11_30_00_00_00`. One row per resource id a write of an ancestor link locked, created on demand: writes of one subtree lock these rows instead of the application's, so they wait for each other ([Important behaviour](06-ancestor-table.md#important-behaviour)). The primary key is the only index. `authz:ancestors-rebuild` deletes the rows of the rebuilt type whose id has no resource row and that no `@Parent` column names.

| Column | Type | Meaning |
| --- | --- | --- |
| `resource_type` | varchar(64), PK | The resource's type. |
| `resource_id` | varchar(64), PK | The resource's id as text. |

### `authz_scope_attribute`

Migration `AuthzScopeAttribute_2026_10_02_00_00_00` creates it, `AuthzScopeAttributeKey_2026_11_25_00_00_00` gives it the key `id`; record `ScopeAttributeRecord`. One row per scalar leaf of a scope node's attributes. The unique index `authz_scope_attribute_leaf` on `(scope_type, scope_id, path)` keeps one row per leaf. One key column is what the ORM write capture and row history need to follow a table.

On MySQL the four key columns get a binary collation: `utf8mb4_0900_bin` (MySQL 8), which compares byte for byte, or `utf8mb4_bin` on a server without it (MySQL 5.7, MariaDB), which ignores trailing blanks. Scopes and paths that differ only by case, accents or Unicode normal form are different leaves on every server, as on PostgreSQL and SQLite; ones that differ only by trailing blanks are one leaf on MySQL 5.7 and MariaDB, as before the upgrade. `DbScopeAttributeStore` refuses a scope type, scope id or path that is not well-formed UTF-16 (a lone surrogate, which every driver would store as U+FFFD).

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | varchar(64), PK | `scopeAttributeId(scope_type, scope_id, path)`: the SHA-256 hex of the JSON array of the three. `DbScopeAttributeStore` computes it; a row inserted any other way must carry it. |
| `scope_type` | varchar(64) | The scope's type. |
| `scope_id` | varchar(64) | The scope's id; `''` for `$global`. |
| `path` | varchar(160) | The dotted leaf path. |
| `value_json` | varchar(1024) | The leaf as JSON (`@Json` on the record). |
| `value_text` | varchar(255), null | Every scalar as text. |
| `value_num` | decimal(20,6), null | A number below 10^14 in magnitude. |
| `updated_by` | varchar(100), null | The actor's principal key. |
| `updated_at` | datetime | The write's instant. |

### `authz_scope_attribute_version`

Same migration, record `ScopeAttributeVersionRecord`. One row (`id` 1), seeded by the migration.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | int, PK | Always 1. |
| `version` | varchar(36) | A fresh UUID on every write. |
| `updated_at` | datetime | The last write's instant. |

### The changelog tables

Migration `AuthzChangeLog_2026_11_04_00_00_00` creates `authz_change_log` and `authz_policy_version`; `AuthzChangeLogHorizon_2026_11_06_00_00_00` creates the other two and adds the column `before`. `DbChangeLog` writes them, and [decision replay](10-decision-replay.md) reads them.

| Table | One row is |
| --- | --- |
| `authz_change_log` | One change of authz state, written in the transaction of the change: `seq` (PK), `at`, `kind`, `op`, `key`, `payload`, `before`, `actor`, `trace_id`. |
| `authz_change_log_horizon` | Since when every write of a `kind` is in the log; for the kind `column`, one row per `resource_type`, with a `fingerprint` of its relation columns. |
| `authz_change_log_lost` | A write that escaped the log: `kind`, `resource_type`, `at`. Coverage starts again there. |
| `authz_policy_version` | One policy the app ran: `policy_hash` (PK), `ir`, `first_seen_at` ([Policy versions](09-policy-versions.md)). |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `DbScopeAttributeStore` | Not registered. Register the class under `ScopeAttributeStore` and `WritableScopeAttributeStore`; both resolve one instance. | | `MemoryScopeAttributeStore` (`@spinajs/authz`) | The constructor takes no arguments; register your own `WritableScopeAttributeStore` instead. |
| `AncestorRecord`, `ScopeAttributeRecord`, `ScopeAttributeVersionRecord` | ORM models on `@Connection('authz')`, registered when the package is imported | | | Not meant to be replaced. Write through the ancestor middleware and `AuthzAdmin`, never through the records. |
| `readAncestors(refs)` | exported function | | | Reads the rows of each ref as resource, keyed by `resourceKey`, nearest first. One statement per resource type. |
| `checkResourceConnections(orm)` | exported function, run by `AuthzOrmContributor` | | | Call it in a test to assert the connection rule. |
| `scopeAttributeId(scopeType, scopeId, path)` | exported function | | | The `id` of a leaf row of `authz_scope_attribute`; pass `''` as `scopeId` for `$global`. |
| `recordDriver(record)`, `requireTransaction(record, tx, where)`, `requireConnection(record, driver, where)`, `selectFrom(record)` | exported from `@spinajs/authz-orm/records`, which registers none of authz-orm's models, observers or middlewares | | | The driver, transaction or query of a record on the `authz` connection; the ORM's connection errors become the `AuthzConfigError` messages under [Important behaviour](#important-behaviour). The authz-rbac stores use them, and `@spinajs/authz-rbac` re-exports `recordDriver` and `requireTransaction`. |

### Register the database scope attribute store

```ts sample
import { ScopeAttributeStore, WritableScopeAttributeStore } from '@spinajs/authz';
import { DbScopeAttributeStore } from '@spinajs/authz-orm';
import { DI } from '@spinajs/di';

// DI builds the store, so it injects the Orm; both tokens resolve the one instance.
DI.register(DbScopeAttributeStore).as(ScopeAttributeStore);
DI.register(DbScopeAttributeStore).as(WritableScopeAttributeStore);
```

Writes need `authz.admin.backend: 'DbAuthzAdminBackend'`, whose batch transaction runs on the `authz` connection.

## Important behaviour

- **One connection for resources and authz tables.** A resource write, `authz:ancestors-verify` or `authz:ancestors-rebuild` on another connection fails before it touches a row: `… runs on connection "X", but authz_resource_ancestor is on connection "Y" (db.Aliases.authz)`.
- **The Orm must be resolved.** A record used before the `Orm` resolved fails with `AuthzConfigError` (`the Orm is not resolved yet; resolve it (await DI.resolve(Orm)) before the authz tables are used`). A missing alias fails with `no ORM connection answers to "authz"; set db.Aliases.authz`. `DbScopeAttributeStore` follows the same rule when it is built with `new`.
- **No hand-made chunks.** `readAncestors`, the ancestor writes, `readParents`, `findRows` and the scope attribute writes run one statement per type or class. The ORM splits long inserts and binds long `whereIn` lists ([`@spinajs/orm-sql` statements](../orm-sql/03-statements.md)).
- **An id no row can hold stays out of the query.** Before it loads resource rows by id, authz-orm asks the ORM's `lookupValue()` whether the key column's type can hold the text id (a non-numeric id on an integer column, integer text beyond the column's range, a non-UUID on a UUID column). Such an id is a miss, never a bound value. The key column is found in any case (`findColumn()`).
- **Ids on MySQL.** Do not use ids that differ only in case: the change log and the idempotency keys treat them as one.
- **A bad scope attribute row names its path.** Reads take `path` and `value_json` raw and parse each row. Text that is not JSON throws `AuthzConfigError` (`authz_scope_attribute row "<path>": value_json holds …, not JSON`) with the `SyntaxError` as cause; JSON that is not a scalar throws `… not a scalar`.
- **Writes queue on the version row.** `write()` and `forget()` update `authz_scope_attribute_version` first. Its row lock queues concurrent writers, so each reads the node only after the one before it committed. A missing version row throws `AuthzConfigError` naming the migration.
- **Writes need the admin transaction.** Outside an `AuthzAdmin` transaction, `write()` and `forget()` throw `AuthzConfigError` (`stores write only inside an AuthzAdmin transaction`); a transaction on another connection throws the connection message above.
- **A migration run after boot.** Tables created after the `Orm` booted need `db.StrictTableCheck: false` at boot and `orm.reloadTableInfo({ strict: true })` before the records read them ([the authz guide](../authz-rbac/README.md)).

## Best practices

- Map `db.Aliases.authz` once, in the app's config, to the connection that holds the `@AccessResource` tables.
- Migrate `default` and the `authz` connection in the same run when the alias points elsewhere.
- After a raw import of rows with `@Parent` columns, run `authz:ancestors-rebuild`; `authz:ancestors-verify` exits with code 1 on drift.

## Patterns and antipatterns

```ts
// Don't: no package reads these keys, so the tables stay on 'default'
export default { authz: { admin: { connection: 'main' }, rbac: { connection: 'main' } } };

// Do
export default { db: { Aliases: { authz: 'main' } } };
```

## Related

- [Access lists](01-access-lists.md): `.within()` and the RBAC term read `authz_resource_ancestor`.
- [`@spinajs/authz`](../authz/04-host-boot-and-configuration.md#the-authz-connection): `AUTHZ_CONNECTION`, the alias every authz table uses.
- [`@spinajs/authz-rbac`](../authz-rbac/README.md): the RBAC stores and migrations on the same alias.
- [`@spinajs/orm` connections](../orm/01-connections.md): `db.Aliases` and `db.StrictTableCheck`.
- [The ancestor table](06-ancestor-table.md): how the middleware and the CLI keep `authz_resource_ancestor` right.
- [Database audit](08-database-audit.md): `authz_audit`, on its own connection name `authz-audit`.
