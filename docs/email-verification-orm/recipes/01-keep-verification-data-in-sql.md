# Keep email verification data in your SQL database

Move the verdict cache and the domain lists of `@spinajs/email-verification` from process memory into four tables on a connection your app already has. Every app node and the `spinajs` CLI then share one block list and one verdict cache, and a timer on each node deletes the rows that have expired.

## When to use

- The app runs more than one process, or you edit the block and allow lists with the `email-verification:*` CLI commands. The default in-memory store is private to each process.
- You already run a SQL database through `@spinajs/orm` and apply migrations as a deploy step, so you do not want Redis or DynamoDB only for this.

## What you need

- Packages: `@spinajs/email-verification`, `@spinajs/email-verification-orm`, `@spinajs/orm` and your ORM driver, for example `@spinajs/orm-mysql`.
- A connection in `db.Connections`, here named `main`. See [Connections](../../orm/01-connections.md) and [Connect to MySQL or MariaDB](../../orm-mysql/recipes/01-connect-to-mysql.md).
- `npx spinajs migrate-up` in your deploy. See [Deploying migrations](../../orm/31-running-migrations.md#deploying-migrations).

## Steps

1. Install the store package next to the service:

```sh
npm install @spinajs/email-verification @spinajs/email-verification-orm
```

2. Select the store in a config module. Import the package from that module: the app and the `spinajs` CLI both load config files, so both processes register `OrmEmailVerificationStore` and its migration ([why](../../email-verification/05-cli.md#the-store-package-in-the-cli-process)).

```ts sample
// config/email-verification.ts in your app, built to email-verification.js
import '@spinajs/email-verification-orm';

const config = {
  emailVerification: {
    enabled: true,
    store: 'OrmEmailVerificationStore',
    orm: { cleanupIntervalMs: 300000 },
  },
  db: { Aliases: { 'email-verification-connection': 'main' } },
};

export default config;
```

| Key | What it does here |
| --- | --- |
| `store` | Picks the store by class name. The default is `MemoryEmailVerificationStore`. |
| `orm.cleanupIntervalMs` | How often each node deletes expired rows. The default is `600000` (10 minutes), the minimum `1000`. |
| `db.Aliases` | Points `email-verification-connection`, the name that the queries and the migration use, at a `db.Connections` entry. |

3. Apply the migration. `EmailVerification_2026_10_21_00_00_00` creates its tables on the connection that the alias names, here `main`. Until it is applied, `Orm` refuses to boot with `PendingMigrationsException`, in the app and in the CLI commands alike.

```sh
npx spinajs migrate-up
```

It creates four tables:

| Table | Holds |
| --- | --- |
| `email_verification_verdicts` | One cached verdict per verifier and domain, with `expires_at` |
| `email_verification_sources` | One row per list source, pointing at its live generation of entries |
| `email_verification_entries` | The listed domains, one row per domain and generation |
| `email_verification_meta` | `listVersion` and the sync state of each list source |

4. Fill the lists and check them. `sync` downloads the configured sources (by default the `disposable-email-domains` block list), `block` adds a domain to the `admin` source, and `list` prints what is now in the database.

```sh
npx spinajs email-verification:sync
npx spinajs email-verification:block throwaway.example
npx spinajs email-verification:list --kind block --source admin
```

The last command prints `block admin throwaway.example`. Running app nodes see the new entry within `emailVerification.lists.refreshSeconds` (30 seconds by default), without a restart.

5. Check addresses as before. Your code does not change with the store:

```ts sample
import { DI } from '@spinajs/di';
import { EmailVerification } from '@spinajs/email-verification';

/** Returns the client-safe error code, or null when the address may register. */
export async function registrationRefusal(email: string): Promise<string | null> {
  const verification = await DI.resolve(EmailVerification);
  const result = await verification.check(email);
  return result.allowed ? null : result.code;
}
```

`check('anna@throwaway.example')` now returns `{ allowed: false, code: 'email_domain_refused', source: 'list:admin', reason: 'listed', ... }` on every node. For a domain no list decides, the `DnsVerifier` answer is stored in `email_verification_verdicts` for 24 hours (1 hour for a refusal), so the other nodes do not ask DNS about it again until the row expires.

6. Leave the cleanup to the store. When it resolves, `OrmEmailVerificationStore` starts a timer that calls `cleanupExpired()` every `cleanupIntervalMs`. The timer is `unref`ed, so it never keeps a script or a test process alive. Each sweep:
   1. deletes verdict rows whose `expires_at` has passed, 500 rows per statement;
   2. deletes the entries of generations that no source points at and whose newest row is older than one hour. A list write that failed halfway leaves such rows.

## How it works

- Every store call uses the connection `email-verification-connection` of the `Orm`. When there is no such connection or alias, the call throws `InvalidOperation`.
- A read ignores an expired verdict at once. The sweep only reclaims the space.
- A list write never edits rows in place. It inserts the new set of domains under a fresh generation id, moves the source row to it with a compare-and-set, changes `listVersion`, then deletes the old generation. A reader that sees a source move while it reads starts again, so it never returns half of an old list and half of a new one. No transaction is used.
- Other processes compare `listVersion` and reload the lists when it changed.

The table columns, the retry limits and the full write flow are in [ORM store](../01-orm-store.md).

## Variations

- **Run the sweep yourself**, from a maintenance script or a test. `cleanupExpired()` returns the number of rows it deleted.

```ts sample
import { DI } from '@spinajs/di';
import { OrmEmailVerificationStore } from '@spinajs/email-verification-orm';

export async function sweepEmailVerification(): Promise<number> {
  const store = await DI.resolve(OrmEmailVerificationStore);
  return store.cleanupExpired();
}
```

- **Sweep from one node only.** By default every node runs the sweep. Subclass the store, override the protected `runCleanup()`, and set `emailVerification.store` to `'WorkerEmailVerificationStore'`. Import the subclass's module from the config module, as in step 2.

```ts sample
import { Injectable } from '@spinajs/di';
import { EmailVerificationStore } from '@spinajs/email-verification';
import { OrmEmailVerificationStore } from '@spinajs/email-verification-orm';

@Injectable(EmailVerificationStore)
export class WorkerEmailVerificationStore extends OrmEmailVerificationStore {
  protected async runCleanup(): Promise<void> {
    // Web nodes only read and write; the worker process reclaims expired rows for all of them.
    if (process.env.APP_ROLE !== 'worker') return;
    await super.runCleanup();
  }
}
```

- **A database of its own.** Add a second entry to `db.Connections` in the same config file as the first, and name it in the alias, or give it the name `email-verification-connection`. The migration and every query follow.
- **Tests.** Point the connection at an in-memory SQLite database and apply the migration per test run; see [Test against an in-memory database](../../orm-sqlite/recipes/02-test-with-an-in-memory-database.md).

## Pitfalls

- **Set the alias in a config file, not in a `FrameworkConfiguration` subclass.** `migrate-up` and the other CLI commands do not run your app's entry module. Without the alias they skip the migration, with a warning, and the app then refuses to boot because it is pending.
- **Do not add the connection by merging a `db.Connections` array from another config file.** Arrays in config files replace each other, and `_.merge` in a configuration class merges them index by index, which overwrites the app's first connection. Define the store's connection next to the others.
- **A wrong connection does not stop the app.** A store error never blocks a check: it is logged, verdicts are not cached, and the list verifier answers `unknown` until a list load succeeds, so nothing is blocked by a list. The exception is an `Orm` that cannot resolve, because the migration is pending or the database cannot be reached: then `EmailVerification` does not resolve either. After a deploy, run `email-verification:list` once and look for the error `no ORM connection or alias named email-verification-connection` in the logs.
- **Keep the clocks in sync.** Expiry and the one-hour grace of the sweep compare `Date.now()` values written by different nodes. Run NTP on every node.
- **Rolling the migration back drops all four tables**, the hand-made `admin` entries included. Export them first with `email-verification:list --source admin`.

## See also

- [ORM store](../01-orm-store.md): tables, configuration, write and cleanup flow
- [Choosing a store](../../email-verification/06-choosing-a-store.md)
- [Domain lists and sync](../../email-verification/04-domain-lists-and-sync.md)
- [CLI](../../email-verification/05-cli.md)
- [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)
