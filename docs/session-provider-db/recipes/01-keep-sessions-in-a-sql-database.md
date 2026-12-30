# Keep sessions in your SQL database

By default sessions live in the memory of one process: a restart signs everyone out, and a second instance does not know them. `DbSessionStore` keeps them in a `user_sessions` table of a database you already run, with the indexes every session lookup needs and a sweep that deletes expired rows.

## When to use

- The app runs on more than one instance, or restarts sign users out.
- You already run MySQL / MariaDB, PostgreSQL or SQLite and do not want a Redis only for sessions.
- Support or a "your devices" page must see a user's sessions, and a ban must end them on every instance.

## What you need

- Packages: `@spinajs/session-provider-db`, `@spinajs/authn-session`, `@spinajs/orm` and one ORM driver, for example `@spinajs/orm-mysql`.
- A configured `db` connection. See [Connections](../../orm/01-connections.md).
- The session issuer from `@spinajs/authn-session` already in use; the store only changes where its sessions are kept. See [Session stores](../../authn-session/04-session-stores.md).

## Steps

1. Install the packages:

```sh
npm install @spinajs/session-provider-db @spinajs/authn-session @spinajs/orm @spinajs/orm-mysql
```

2. Import the driver and the store from your application's entry module. The import registers `DbSessionStore` and its migrations, so it must run before anything builds the session issuer.

```ts sample
import '@spinajs/orm-mysql';
import '@spinajs/session-provider-db';
```

3. Select the store and give it a connection. `authn.session.service` names the store class; the alias points the store's connection name, `session-provider-connection`, at your main database.

```ts sample
const config = {
  authn: {
    session: {
      service: 'DbSessionStore',
      expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 },
    },
  },
  db: {
    DefaultConnection: 'main',
    Aliases: { 'session-provider-connection': 'main' },
    Connections: [
      {
        Name: 'main',
        Driver: 'orm-driver-mysql',
        Host: '127.0.0.1',
        Port: 3306,
        User: 'app',
        Password: 'secret',
        Database: 'shop',
      },
    ],
  },
};

export default config;
```

4. Create the table before the application starts. `npx spinajs migrate-up` applies the four shipped migrations with the rest of your migrations. Until it runs, `DI.resolve(Orm)` and building the session store fail with `PendingMigrationsException`. An application that [migrates itself](../../orm/31-running-migrations.md) calls `resolveMigrationTool()` and `migrate()` before it resolves the session store, the session issuer or anything that uses them; after the store the call is refused.

```sh
npx spinajs migrate-up
npx spinajs migrate-status
```

| Migration | What it adds |
| --- | --- |
| `UserSessionDBSqlMigration_2022_06_28_01_20_00` | The `user_sessions` table, the unique index on `SessionId`, and indexes on `Subject` and `ImpersonatorId` |
| `UserSessionExpirationIndex_2026_10_21_00_00_00` | The index `user_sessions_expiration_idx` on `Expiration` |
| `UserSessionExternalKey_2026_10_21_00_01_00` | The `ExternalKey` column and its index `user_sessions_external_key_idx` |
| `UserSessionTenant_2026_12_04_00_00_00` | The `Tenant` column and its index `user_sessions_tenant_idx` |

5. Size the expired-session sweep, when the defaults do not fit. Every instance deletes expired rows every `cleanupInterval` milliseconds (default `600000`, 10 minutes), `cleanupBatch` rows per `DELETE` (default `500`).

```ts sample
const config = {
  authn: {
    session: {
      db: {
        cleanupInterval: 5 * 60 * 1000,
        cleanupBatch: 1000,
      },
    },
  },
};

export default config;
```

Sign in once and the table has a row: `SessionId` holds `sha256` of the raw session id, never the id itself, and `Subject` the owner, such as `user:<uuid>`.

## How it works

- The session issuer calls the store for every read and write. Each call reads through one index of the table:

| Index | Column | Used by |
| --- | --- | --- |
| primary key, `session_id_user_session_idx` | `SessionId` | every request (`restore`, `touch`), logout (`SessionIssuer.revoke()`), `save` |
| `user_sessions_subject_idx` | `Subject` | `SessionIssuer.revokeAll()` and `list()`: a ban, "sign out everywhere", the device list |
| `user_sessions_impersonator_idx` | `ImpersonatorId` | `revokeAll(admin, { includeImpersonations: true })` |
| `user_sessions_expiration_idx` | `Expiration` | the expired-session sweep |
| `user_sessions_external_key_idx` | `ExternalKey` | `SessionIssuer.revokeByExternal()`: back-channel logout from an identity provider |
| `user_sessions_tenant_idx` | `Tenant` | `DefaultSessionIssuer.revokeTenant()`: the deletion of a tenant |

- An expired row is absent at once: `restore()` returns `null` for it. The sweep only frees the space. It selects up to `cleanupBatch` expired keys through the `Expiration` index, deletes them only if they are still expired, and repeats until a round finds fewer. A second pass deletes `pending` rows (a login still waiting for its second factor) that carry no expiration.
- `Expiration` `NULL` means "never" for an `active` session, written when the expiration strategy returns none. A `pending` row without one counts as expired.

See [Database session store](../01-db-session-store.md) for every flow and [Session table and migrations](../02-session-table-and-migrations.md) for the columns.

## Variations

- **A database of its own.** Leave out the alias and add a connection with `Name: 'session-provider-connection'`. `user_sessions` has no foreign key, so it needs no other table. See [Connection binding](../03-extending-the-session-store.md#connection-binding).
- **An index of your own.** Add a migration on `session-provider-connection` with a timestamp later than `2026_12_04_00_00_00`, and import its module from the entry. See [Extra migrations](../03-extending-the-session-store.md#extra-migrations) and [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md).
- **A different lifetime.** `authn.session.expiration.service` picks `AbsoluteExpiration`, `SlidingExpiration` or `SlidingCappedExpiration`, for every store. See [Expiration strategies](../../authn-session/03-expiration-strategies.md).
- **Sweep from one job instead of every instance.** See [Sweep expired sessions from one scheduled job](02-sweep-expired-sessions-from-a-scheduled-job.md).

## Pitfalls

- **No alias and no connection named `session-provider-connection`.** The ORM logs `Cannot find connection session-provider-connection` and skips the migration with a warning, so `user_sessions` is never created.
- **`cleanupInterval: 0` with no other sweep.** It turns the timer off, so nothing deletes expired rows and the table grows. Schedule the sweep as in [recipe 2](02-sweep-expired-sessions-from-a-scheduled-job.md). A value above `2147483647` fails the boot, because Node would run such a timer every millisecond.
- **Deleting a user.** The table has no foreign key to `users`: call `SessionIssuer.revokeAll()` before you delete the account, or its sessions stay live until they expire.
- **Reading `user_sessions` with your own queries.** `Data` comes back as an object on MySQL and PostgreSQL and as text on SQLite. Go through `SessionIssuer` (`list()`, `revokeAll()`), which also hashes ids for you.
- **A strategy that never expires sessions.** Every active row then has `Expiration` `NULL`, and each sweep's second pass reads all of them to check their `State`.

## See also

- [Database session store](../01-db-session-store.md)
- [Session table and migrations](../02-session-table-and-migrations.md)
- [Revocation and the session list](../../authn-session/02-revocation-and-session-list.md)
- [Running migrations](../../orm/31-running-migrations.md#deploying-migrations)
- [Applying migrations](../../orm-cli/01-applying-migrations.md)
