# Keep authentication state in your SQL database

`@spinajs/authn` keeps login throttles, reset and invite secrets, external identity links, nonces and MFA enrolments behind ports. Import `@spinajs/authn-orm` and every port gets a store on your SQL database, shared by every app instance and kept across restarts. This recipe sets it up, applies its migration, tests against it and keeps its tables small.

## When to use

- The app runs on more than one instance, or restarts, and logins, resets and MFA must work the same on each.
- You use `@spinajs/authn-oidc` or `@spinajs/authn-keys`: they need an `IdentityLinkStore` or a `NonceStore`, and this package registers them.
- You use `@spinajs/authn-totp` or the email-code step and need somewhere to keep enrolments and recovery codes.

## What you need

- Packages: `@spinajs/authn-orm`, `@spinajs/authn`, `@spinajs/orm`, one driver such as `@spinajs/orm-sqlite` or `@spinajs/orm-postgres`, and `@spinajs/orm-cli` for `npx spinajs migrate-up`.
- `db.DefaultConnection`: every model and the migration of this package run on the `default` connection.
- `authn.audit.hashKey.secret`: at least 32 characters, from a secret reference. The database throttle keys its rows with it.

## Steps

1. Install the packages and import `@spinajs/authn-orm` once, in a module your app loads at start. The import registers the stores, the six `authn_*` models and the migration `AuthnInitial_2026_10_02_00_00_00`.

```sh
npm install @spinajs/authn-orm @spinajs/authn @spinajs/orm @spinajs/orm-postgres
npm install -D @spinajs/orm-cli
```

2. Point the `default` connection at your database and set the hash key. Naming `DbAuthnThrottle` is optional: with `authn.throttle.service` unset the core already picks it, because it is the only throttle registered besides `MemoryAuthnThrottle`.

```ts
export default {
  db: {
    DefaultConnection: 'main',
    Connections: [{ Name: 'main', Driver: 'orm-driver-postgres', Host: 'db', Database: 'app', User: 'app', Password: '<from a secret reference>' }],
  },
  authn: {
    throttle: { service: 'DbAuthnThrottle' },
    audit: { hashKey: { secret: '<32+ characters, from a secret reference>' } },
  },
};
```

3. Apply the migration before the app starts. The app never migrates itself: while `AuthnInitial_2026_10_02_00_00_00` is pending, `Orm.resolve()` fails with `PendingMigrationsException`. Run `npx spinajs migrate-up` as a deploy step, as in [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md). It sees this package's migration only in a process that imports `@spinajs/authn-orm` (or lists it in the app manifest); `npx spinajs migrate-status` shows whether it does. A deploy script of your own makes the import explicit:

```ts sample
import '@spinajs/authn-orm';
import { resolveMigrationTool } from '@spinajs/orm';

/** Run once per release, before the new version serves traffic. */
export async function migrateBeforeStart(): Promise<void> {
  const migrator = await resolveMigrationTool();
  await migrator.migrate();

  // the tool's Orm skipped the table check; fail the deploy here if a model still has no table
  await migrator.Orm.reloadTableInfo({ strict: true });
}
```

4. In tests, migrate a throwaway database before anything resolves the `Orm`, with the `db` configuration pointing at SQLite `Filename: ':memory:'`. Every store then runs real SQL.

```ts sample
import { DbSecretStore } from '@spinajs/authn-orm';
import { DI } from '@spinajs/di';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';

export async function secretStoreOnFreshDatabase(): Promise<DbSecretStore> {
  DI.clearCache();
  await migrateTestDatabase(DI.RootContainer);
  return await DI.resolve(DbSecretStore);
}
```

5. Purge spent rows on a schedule. Each store purges by itself on every 64th call, at most 500 rows at a time, so a quiet store keeps its dead rows. A nightly job empties the three tables that grow with traffic:

```ts sample
import { DbAuthnThrottle, DbNonceStore, DbSecretStore } from '@spinajs/authn-orm';
import { DI } from '@spinajs/di';

async function drain(purge: () => Promise<number>): Promise<number> {
  let removed = 0;
  for (let batch = await purge(); batch > 0; batch = await purge()) {
    removed += batch;
  }
  return removed;
}

export async function purgeAuthnTables(): Promise<Record<string, number>> {
  const throttle = await DI.resolve(DbAuthnThrottle);
  const secrets = await DI.resolve(DbSecretStore);
  const nonces = await DI.resolve(DbNonceStore);

  return {
    authn_throttle: await drain(() => throttle.purge()),
    authn_secret: await drain(() => secrets.purge()),
    authn_nonce: await drain(() => nonces.purge()),
  };
}
```

Run it from a scheduled task, as in [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md).

## How it works

Each store fills a port of `@spinajs/authn` or a strategy package, so the authn code never names a table:

| Port | Store | Table |
| --- | --- | --- |
| `AuthnThrottle` | `DbAuthnThrottle` | `authn_throttle` |
| `SecretStore` | `DbSecretStore` | `authn_secret` |
| `IdentityLinkStore` | `DbIdentityLinkStore` | `authn_identity` |
| `NonceStore` | `DbNonceStore` | `authn_nonce` |
| `MfaSecretStore` | `DbMfaStore` | `authn_mfa`, `authn_recovery_code` |
| `RecoveryCodeStore` | `DbRecoveryCodeStore` | `authn_recovery_code` |
| `MfaEnrolments`, `MfaEnrolmentMarks` | `DbMfaEnrolments`, `DbMfaEnrolmentMarks` over `DbMfaStore` | `authn_mfa` |

Every store injects the `Orm`, so resolving one in a worker or a CLI command binds the models too. Each decision (claim a nonce, redeem a secret, count an attempt) is one conditional statement, so it holds across instances without a transaction. Secrets are never stored in clear: SHA-256 for secrets and recovery codes, cipher text for MFA secrets, an HMAC for throttle keys. Tables and columns are listed in [Models and schema](../07-models-and-schema.md).

## Variations

- **Report from the tables.** Read them through the exported models (`AuthnMfa`, `AuthnIdentity`, ...) from a service that injects the `Orm`, and build `identity` filters with `identityKey()`. See [List the users with a confirmed authenticator](../07-models-and-schema.md#list-the-users-with-a-confirmed-authenticator).
- **Unit tests without a database.** Register `MemoryNonceStore` under `NonceStore` (see [Nonce store](../04-nonce-store.md#run-oidc-callback-tests-without-a-database)), or `MemorySecretStore` of `@spinajs/authn-testing` under `SecretStore`.
- **Tune the throttle.** The backoff per flow is configured under `authn.throttle`; see [Slow down password guessing on several instances](../../authn/recipes/08-slow-down-password-guessing.md).

## Pitfalls

- **`Migration.OnStartup` on the connection.** v4 refuses the key with an `OrmException` at boot. Remove it and migrate as in step 3.
- **No `db.DefaultConnection`.** The models run on `default`; without it every store fails on its first statement.
- **Unused stores still need their tables.** With `db.StrictTableCheck` on (the default), the import makes all six tables required, whether the app uses every store or not.
- **A worker without the hash key.** A process that resolves `DbAuthnThrottle` with `authn.audit.hashKey.secret` unset keys rows with a random key of its own, so its rows match nobody else's. Give every process the same configuration.
- **MySQL and MSSQL.** Their default collations ignore case, and writes keyed by identity follow the collation. Give the identity columns a binary collation there; see [Drivers and known gaps](../07-models-and-schema.md#drivers-and-known-gaps).

## See also

- [Models and schema](../07-models-and-schema.md)
- [Database throttle](../01-throttle.md)
- [`@spinajs/orm` Migrations](../../orm/10-migrations.md)
- [Confirm an action with a single-use link](02-confirm-an-action-with-a-single-use-link.md)
