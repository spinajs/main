# Row security, session settings and locks

PostgreSQL can filter the rows of a table by itself, with row level security policies that read a setting of the transaction. This page shows the SQL this driver writes for policies, settings and locks, which roles policies do not stop, and how to replace each part. The builder API is shared: [policies](../orm/32-row-level-security.md), [conditions](../orm/28-filtering.md#conditions-on-session-settings), [providers of settings](../orm/34-session-settings.md). For tenants use [`@spinajs/tenancy-orm`](../tenancy-orm/06-row-level-security.md), which writes the policies for you. PGlite inherits everything here except the session advisory lock.

## How it works

1. A migration creates a policy with `schema().createPolicy()` and switches row level security on with `schema().rowSecurity(table).enable().force()`.
2. A `ConnectionSessionSettings` provider answers with the settings of the current request.
3. Every statement outside a transaction becomes `BEGIN`, `SELECT set_config(...)`, the statement and `COMMIT`, on one pooled client. `transaction()` sends the settings once, right after `BEGIN`.
4. PostgreSQL adds the policy's condition to the statement. A row that does not match is not read, updated or deleted; a written row that does not match fails with SQLSTATE `42501`, an `OrmException`.
5. The settings end with the transaction, so the client returns to the pool without them.

```mermaid
sequenceDiagram
  participant App
  participant D as PostgresOrmDriver
  participant S as PostgreSQL
  App->>D: Invoice.where('Status', 'open')
  D->>D: settings() of every provider
  D->>S: BEGIN
  D->>S: SELECT set_config('app.tenant', 'acme', true)
  D->>S: SELECT ... FROM "invoices" (the policy filters the rows)
  D->>S: COMMIT
```

### Policies

| Builder call | SQL |
| --- | --- |
| `createPolicy('p', 'invoices', (b) => b.for('ALL').to('app').whereColumnIsSessionSetting('tenant_id', 'app.tenant'))` | `CREATE POLICY "p" ON "invoices" FOR ALL TO "app" USING ("invoices"."tenant_id" = NULLIF(current_setting('app.tenant', true), ''))` |
| `dropPolicy('p', 'invoices').ifExists()` | `DROP POLICY IF EXISTS "p" ON "invoices"` |
| `rowSecurity('invoices').enable().force()` | `ALTER TABLE "invoices" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY` |
| `rowSecurity('invoices').noForce().disable()` | `ALTER TABLE "invoices" NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY` |
| `... .whenNoPolicyLeft()` | the same `ALTER TABLE` inside a `DO` block that runs it only when `pg_policy` has no row for the table |

`CREATE POLICY` takes no parameters, so `PostgresLiteralQuoter` writes the values into the text. The compiler throws `InvalidArgument` for a policy that would silently protect nothing: conditions that compile to nothing, an empty `withCheck()`, and a restrictive `INSERT` policy without `withCheck()`.

### Session settings

`PostgresSessionSettingsCompiler` writes one statement for all settings: `SELECT set_config(?, ?, true), set_config(?, ?, true)`. Names and values are bound. The `true` makes them local to the transaction. PostgreSQL accepts a custom setting only under a dotted name, such as `app.tenant`.

### Conditions

| Builder call | SQL |
| --- | --- |
| `whereColumnIsSessionSetting('tenant_id', 'app.tenant')` | `"tenant_id" = NULLIF(current_setting('app.tenant', true), '')` |
| `whereSessionSetting('app.all', 'on')` | `current_setting('app.all', true) = ?` |
| `whereInSessionList('owner', 'app.keys')` | `"owner" IN (SELECT jsonb_array_elements_text(COALESCE(NULLIF(current_setting('app.keys', true), ''), '[]')::jsonb))` |
| `whereInSessionList('owner', 'app.more', 'app.keys')` | the same with `COALESCE(NULLIF(current_setting('app.more', true), ''), NULLIF(current_setting('app.keys', true), ''), '[]')::jsonb` |
| `whereInSessionRecords({ type: 'owner_type', id: 'owner_id' }, 'app.principals', { tenant: 't1' })` | `("owner_type", "owner_id") IN (SELECT e->>'type', e->>'id' FROM jsonb_array_elements(...) AS e WHERE e->>'tenant' = ?)` |
| `whereMemberOfRole('app_ops')` | `pg_has_role(?, 'MEMBER')` |
| `wherePolicyExists('invoices', { permissive: true, except: ['p'] })` | `EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = ?::regclass AND polpermissive AND polname NOT IN (?))` |

An unset or empty setting, and fallback, matches no row in the column, list and record conditions. A list setting that is not valid JSON fails the statement with `DataException`.

### Locks

| Lock | Call | Held until |
| --- | --- | --- |
| Rows | `select()...forUpdate()` / `forShare()` inside `transaction()`: `FOR UPDATE` / `FOR SHARE` | the transaction ends |
| Table, against writers | `driver.Transactions.lockTableShared('orders')`: `LOCK TABLE "orders" IN SHARE ROW EXCLUSIVE MODE`; outside a transaction it throws `InvalidOperation` | the transaction ends |
| A name of your own, in a transaction | `schema().raw('SELECT pg_advisory_xact_lock(?, ?)', advisoryKeyPair(name))` | the transaction ends |
| A name of your own, longer than a transaction | `pg_try_advisory_lock()` on a client from `openDedicatedClient()` | you unlock it or end the client |
| Migration run | [`PostgresMigrationLock`](01-connection-and-pooling.md#migration-lock), taken by the migrator | the run ends |

`advisoryKeyPair(name)` (`@spinajs/orm`) turns a text into the two integers such a lock takes. Prefix the name with your application: the locks are shared by every client of the database.

## Services and extension points

All are registered in the driver's child container; subclass one and register it in a [driver subclass](06-extending-the-driver.md) after `super.resolve()`.

| Service | DI token and lifetime | Default implementation | How to replace or extend |
| --- | --- | --- | --- |
| Create policy | `CreatePolicyCompiler`, `@NewInstance()`, `@Inject(Container)`, resolved with `[builder]` | `PostgresCreatePolicyCompiler` | Override `compile()`. |
| Drop policy | `DropPolicyCompiler`, same lifetime | `PostgresDropPolicyCompiler` | Override `compile()`. |
| Row security switches | `RowSecurityCompiler`, same lifetime | `PostgresRowSecurityCompiler` | Override `compile()`. |
| Sending the settings | `SessionSettingsQueryCompiler`, `@NewInstance()`, resolved with `[builder]` | `PostgresSessionSettingsCompiler` | Override `compile()`; `this.builder.Settings` holds the names and values. |
| Session conditions | `SessionSettingStatement`, `@NewInstance()` | `PostgresSessionSettingStatement` | Override `build()`; `this.Match` holds the kind of the condition. |
| Role and policy conditions | `RoleMembershipStatement`, `PolicyExistsStatement`, `@NewInstance()` | `PostgresRoleMembershipStatement`, `PostgresPolicyExistsStatement` | Override `build()`. |
| Table lock | `Transactions`, one per driver | `PostgresTransactions` | Extend it and override `lockTableShared(table)` or `limitLockWait(seconds)`. |

### Table lock: custom implementation

Fail at once instead of waiting for the writers that hold the table:

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { IdentifierQuoter, Transactions } from '@spinajs/orm';
import { PostgresOrmDriver, PostgresTransactions } from '@spinajs/orm-postgres';

export class ImpatientTransactions extends PostgresTransactions {
  public async lockTableShared(table: string): Promise<void> {
    this.assertInTransaction('lockTableShared');
    const name = this.driver.Container.resolve(IdentifierQuoter).quoteQualified(table);

    // LockTimeout (SQLSTATE 55P03) when another transaction is writing the table
    await this.driver.schema().raw(`LOCK TABLE ${name} IN SHARE ROW EXCLUSIVE MODE NOWAIT`);
  }
}

@Injectable('orm-driver-postgres-impatient')
@NewInstance()
export class ImpatientPostgresDriver extends PostgresOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(ImpatientTransactions).as(Transactions);
  }
}
```

## Important behaviour

- **Some roles skip every policy.** A superuser and a role with `BYPASSRLS` always do; the owner of the table does until `force()`. Connect the application as a role that is none of these, or as the owner of a forced table. The [example below](#refuse-to-start-on-a-role-that-skips-policies) checks it.
- **A builder runs when it is awaited, not where it was made.** The provider is asked at that moment. `scope.run('acme', () => Invoice.where(...))` returns the builder out of the scope, and the policy then hides every row; use `scope.run('acme', async () => Invoice.where(...))`.
- **A policy hides rows without an error.** An update or a delete of a hidden row resolves with `RowsAffected: 0`.
- **A nested `transaction()` keeps the settings of `BEGIN`.** A scope that changes inside the callback has no effect until the next outermost transaction.
- **Statements with settings are not retried** after a lost connection, because each runs in a transaction.
- **Only statements of the ORM carry the settings.** A client from `openDedicatedClient()`, and any other `pg` client, sends none. Set them there yourself with `set_config()`.
- **Session advisory locks do not survive a pooler.** PgBouncer in transaction pooling mode may run the next statement on another server session. Use `pg_advisory_xact_lock()` there. Session settings are safe, because they are local to a transaction.
- **An advisory lock taken with `schema().raw()` outside a transaction** stays on a pooled client that you cannot reach again. Use the `xact` functions inside `transaction()`.

## Best practices

- Write a policy so that a missing setting matches no row: `whereColumnIsSessionSetting()` does.
- Let the database check a switch such as "all tenants" with `whereMemberOfRole()`; any session can set a setting.
- Call `force()` with `enable()`, so that the owner, often the role that runs the migrations, is covered too.
- Take locks in one order everywhere, and call `driver.Transactions.limitLockWait(seconds)` first, so that a waiting transaction ends with `LockTimeout`; for a limit on every transaction see [Transactions](02-transactions.md#transaction-primitives-custom-implementation).

## Patterns and antipatterns

```ts
// Don't: false makes the setting last for the session; the next request on this pooled client reads as this tenant
await driver.schema().raw('SELECT set_config(?, ?, false)', ['app.tenant', tenant]);

// Do: a ConnectionSessionSettings provider, which sends it for one transaction
```

## Examples

### Refuse to start on a role that skips policies

```ts sample
import { DI } from '@spinajs/di';
import { Orm, OrmException } from '@spinajs/orm';

export async function assertPoliciesApply(connection: string): Promise<void> {
  const driver = (await DI.resolve(Orm)).Connections.get(connection)!;
  const [role] = (await driver.schema().raw('SELECT rolname AS name, rolsuper OR rolbypassrls AS bypasses FROM pg_roles WHERE rolname = current_user')) as Array<{ name: string; bypasses: boolean }>;

  if (role.bypasses) {
    throw new OrmException(`connection ${connection} uses the role ${role.name}, which skips row level security`);
  }
}
```

### Number invoices without gaps

The advisory lock makes concurrent calls for one year take turns; the number is free again when the transaction rolls back.

```ts sample
import { DI } from '@spinajs/di';
import { Orm, advisoryKeyPair } from '@spinajs/orm';

export async function createInvoice(year: number, total: number): Promise<number> {
  const driver = (await DI.resolve(Orm)).Connections.get('main')!;

  return driver.transaction(async () => {
    await driver.schema().raw('SELECT pg_advisory_xact_lock(?, ?)', advisoryKeyPair(`shop:invoice-number:${year}`));

    const [last] = (await driver.schema().raw('SELECT COALESCE(MAX("number"), 0) AS n FROM "invoices" WHERE "year" = ?', [year])) as Array<{ n: number }>;
    const number = last.n + 1;

    await driver.insert().into('invoices').values({ year, number, total });
    return number;
  });
}
```

### Run a long job on one instance only

A session lock on a client of its own holds no transaction open while the job runs. If the process dies, the server frees the lock.

```ts sample
import { DI } from '@spinajs/di';
import { Orm, advisoryKeyPair } from '@spinajs/orm';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';

export async function runExclusive(name: string, job: () => Promise<void>): Promise<boolean> {
  const driver = (await DI.resolve(Orm)).Connections.get('main') as PostgresOrmDriver;
  const client = await driver.openDedicatedClient(`shop-job:${name}`);

  try {
    // a pg client of your own: $1 placeholders and `rows`, not the ORM's
    const { rows } = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1, $2) AS locked', advisoryKeyPair(`shop:job:${name}`));
    if (!rows[0].locked) {
      return false;
    }

    await job();
    return true;
  } finally {
    // ending the session releases the lock
    await client.end();
  }
}
```

## Related

- [Session settings](../orm/34-session-settings.md): the provider, and when it is asked.
- [Row level security policies](../orm/32-row-level-security.md): every method of the policy builders.
- [Transactions](02-transactions.md): what a transaction pins, and how to retry one.
- [Row level security for tenants](../tenancy-orm/06-row-level-security.md): policies written from your models.
