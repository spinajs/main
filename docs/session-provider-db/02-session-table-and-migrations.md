# Session table and migrations

The store keeps every session in one table, `user_sessions`, mapped by the `DbSession` model on the connection named `session-provider-connection`. Four migrations build the table through the schema builder.

## How it works

### Connection

1. `DbSession` carries `@Connection('session-provider-connection')` and `@Model('user_sessions')`.
2. When `Orm` resolves, it binds the model to the driver stored under `session-provider-connection`: a connection with that `Name`, or a `db.Aliases` entry that points the name at another connection.
3. Each migration carries `@Migration('session-provider-connection')`. Importing the package registers them in DI, and the ORM's `DiRegistryMigrationSource` finds them; no directory scan is needed.
4. [`npx spinajs migrate-up`](../orm/31-running-migrations.md#deploying-migrations) applies the pending ones, in timestamp order with the other migrations of the same driver; `Orm.resolve()` (`DI.resolve(Orm)`) fails while one is pending.

When no connection or alias has the name, `Orm` logs `Cannot find connection session-provider-connection` for the model and skips the migrations with a warning. Every call of the store then throws `OrmConnectionMissing`, which names the model and the connection.

### The migrations

| Migration | `up()` | `down()` |
| --- | --- | --- |
| `UserSessionDBSqlMigration_2022_06_28_01_20_00` | Creates `user_sessions`, the unique index `session_id_user_session_idx` on `SessionId`, `user_sessions_subject_idx` on `Subject` and `user_sessions_impersonator_idx` on `ImpersonatorId` | Drops the table |
| `UserSessionExpirationIndex_2026_10_21_00_00_00` | Adds the index `user_sessions_expiration_idx` on `Expiration`, which the expired-session sweep reads | Drops the index |
| `UserSessionExternalKey_2026_10_21_00_01_00` | Adds the `ExternalKey` column and `user_sessions_external_key_idx` | Drops both |
| `UserSessionTenant_2026_12_04_00_00_00` | Adds the `Tenant` column and `user_sessions_tenant_idx` | Drops both |

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Connection('session-provider-connection')` | `DbSession` | connection name | Binds the model to that connection or alias. |
| `@Model('user_sessions')` | `DbSession` | table name | Maps the model to the table. |
| `@Primary()` | `DbSession.SessionId` | | Primary key; `destroy()` deletes by it. |
| `@DateTime()` | `DbSession.CreatedAt` | | Converts the column to a luxon `DateTime`. The ORM does not fill it: the store writes `ISession.Creation`. |
| `@DateTime({ nullable: true })` | `DbSession.Expiration` | | As above, for a column that can be `NULL`. |
| `@Column({ family: 'json' })` | `DbSession.Data` | SQL type | States the type of the column for the manifest and `migrate-diff`. It converts nothing. |
| `@Migration('session-provider-connection')` | the four migrations | connection name | Registers the migration for that connection. |

`DbSession.Data` has **no** `@Json()` decorator, only `@Column({ family: 'json' })`: the store writes the string from `encodeSessionData()`, and `@Json()` would encode it a second time.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Aliases['session-provider-connection']` | `string` | unset | a connection `Name` | Points the store's connection name at an existing connection. |
| `db.Connections[].Name` | `string` | | `session-provider-connection` | Alternative to the alias: a dedicated connection with this name. |
| `db.MigrationCheck` | `string` | `fail` | `fail`, `warn`, `off` | What `Orm.resolve()` does with pending or failed migrations; `Migration.Check` overrides it per connection. See [Migrations](../orm/10-migrations.md#configuration). |

```ts
this.Config = _.merge(this.Config, {
  db: {
    DefaultConnection: 'main',
    Aliases: { 'session-provider-connection': 'main' },
    Connections: [{ Name: 'main', Driver: 'orm-driver-postgres', Host: 'db', Database: 'shop' }],
  },
});
```

## Schema

### `user_sessions`

| Column | Type | Meaning |
| --- | --- | --- |
| `SessionId` | `VARCHAR(64)`, primary key, unique index `session_id_user_session_idx` | Storage key: `sha256(rawId)` as 64 hex characters. |
| `CreatedAt` | `NOT NULL`; the driver's datetime type: `DATETIME(3)` on MySQL, `TIMESTAMPTZ(3)` on PostgreSQL, `TEXT` on SQLite | Creation time. |
| `Expiration` | same type as `CreatedAt`, nullable | Absolute expiration; `NULL` means never. A value no datetime converter reads [counts as passed](01-db-session-store.md#unreadable-expiration). |
| `Data` | `NOT NULL`; `JSON` on MySQL, `JSONB` on PostgreSQL, no declared type on SQLite | Session data encoded by `encodeSessionData()`. |
| `Subject` | `VARCHAR(100)`, nullable, index `user_sessions_subject_idx` | Principal key of the owner. The store reads a row without one, or with an empty type or id, as absent. |
| `ImpersonatorId` | `VARCHAR(100)`, nullable, index `user_sessions_impersonator_idx` | Principal key of the impersonator; `NULL` when nobody impersonates. Any other value that is not a principal key with a non-empty type and id [makes the session count as expired](01-db-session-store.md#unreadable-impersonatorid-or-externalkey). |
| `State` | `VARCHAR(16)`, nullable, no default | `active` or `pending`. Any other value reads as `pending`; `touch()` never updates a row with `NULL`. |
| `ExternalKey` | `VARCHAR(64)`, nullable, index `user_sessions_external_key_idx` | `sha256(provider + NUL + sid)` of a login whose ID token carried `sid`; read by back-channel logout. Added by `UserSessionExternalKey_2026_10_21_00_01_00`. A SQLite blob here makes the session count as expired. |
| `Tenant` | `VARCHAR(64)`, nullable, index `user_sessions_tenant_idx` | The tenant id the session is bound to; `NULL` when it is bound to none or across all tenants. Read by `deleteByTenant`. Added by `UserSessionTenant_2026_12_04_00_00_00`. A SQLite blob here makes the session count as expired. |

### `DbSession` model

| Property | Type | Column |
| --- | --- | --- |
| `SessionId` | `string` | `SessionId` |
| `CreatedAt` | `DateTime` | `CreatedAt` |
| `Expiration` | `DateTime \| null` | `Expiration` (`null` when the column is `NULL` or holds no readable datetime) |
| `Data` | `string` | `Data`. MySQL and PostgreSQL give it back as a parsed object, SQLite as text. |
| `Subject` | `string \| null` | `Subject` |
| `ImpersonatorId` | `string \| null` | `ImpersonatorId` |
| `State` | `string \| null` | `State` |
| `ExternalKey` | `string \| null` | `ExternalKey` |
| `Tenant` | `string \| null` | `Tenant` |

### Query scopes

`DbSession` has [query scopes](../orm/16-scopes-and-builder-extensions.md#query-scopes), `DbSessionScopes`, on `query()`, `update()` and `destroy()`:

| Scope | Rows |
| --- | --- |
| `ofSubject(key, impersonations?)` | `Subject` is this principal key; with `impersonations` also `ImpersonatorId`. |
| `live(now)` | `Expiration` after `now`, or `NULL` on an `active` row. |
| `passed(now)` | `Expiration` at or before `now`. |
| `pendingForever()` | `Expiration` `NULL` on a row that is not `active`; counts as expired. |

```ts
const live = await DbSession.query().onPrimary().ofSubject('user:u-1').live(DateTime.now());
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Session connection | ORM connection name `session-provider-connection` | none; you configure it | any connection, through `db.Aliases` | Alias it, or add a connection with that `Name`. See [Extending the session store](03-extending-the-session-store.md#connection-binding). |
| Session migrations | `@Migration('session-provider-connection')`, registered in DI at import | the four [shipped migrations](#the-migrations) | your own migrations on the same name | Add a migration with a later timestamp. See [Extending the session store](03-extending-the-session-store.md#extra-migrations). |

## Important behaviour

- `user_sessions` has no foreign key: a session names its owner by principal key in `Subject`, so the table does not depend on `users` and can live in another database. Deleting a user does not delete the user's sessions; call `SessionIssuer.revokeAll()` first.
- `State` has no default: a default of `active` would activate a row that never passed MFA.
- The first migration creates the table: run it against a database without `user_sessions`. The others alter that table.

## Best practices

- Bind `session-provider-connection` with `db.Aliases` to the application database unless sessions need a database of their own; one connection means one migration plan and one backup.
- Query `user_sessions` through the store, not through `DbSession`: `Data` comes back as a string on one driver and as an object on another.

## Patterns and antipatterns

```ts
// Don't: Data is already JSON text; @Json() stringifies it a second time.
@Json()
public Data: string;

// Do: state only the column type and decode with decodeSessionData() from @spinajs/authn-session.
@Column({ family: 'json' })
public Data: string;
```

## Examples

### Check that the session migrations are applied before a deploy

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { UserSessionDBSqlMigration_2022_06_28_01_20_00, UserSessionExpirationIndex_2026_10_21_00_00_00, UserSessionExternalKey_2026_10_21_00_01_00, UserSessionTenant_2026_12_04_00_00_00 } from '@spinajs/session-provider-db';

const SHIPPED = [UserSessionDBSqlMigration_2022_06_28_01_20_00, UserSessionExpirationIndex_2026_10_21_00_00_00, UserSessionExternalKey_2026_10_21_00_01_00, UserSessionTenant_2026_12_04_00_00_00];

export async function sessionSchemaIsCurrent(): Promise<boolean> {
  const orm = await DI.resolve(Orm);
  const connection = orm.Connections.get('session-provider-connection');
  if (!connection) {
    return false;
  }

  const applied = (await connection.select().from('spinajs_migration')) as Array<{ Migration: string }>;
  return SHIPPED.every((migration) => applied.some((row) => row.Migration === migration.name));
}
```

## Related

- [Database session store](01-db-session-store.md): how the store reads and writes these columns.
- [Running migrations](../orm/31-running-migrations.md): deploying with `migrate-up`, failed runs and `resolve()`.
- [Connections](../orm/01-connections.md): `db.Aliases` and `@Connection`.
