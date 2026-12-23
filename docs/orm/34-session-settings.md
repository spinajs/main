# Session settings

A session setting is a named text value that the database keeps for one transaction. A row level security policy or a trigger reads it to learn who is asking. You register a provider that answers with the settings of the current request; the ORM sends them at the start of every transaction, so application code never does it by hand. PostgreSQL and PGlite support them.

## How it works

1. You register a class over `ConnectionSessionSettings`. All registered providers are resolved from the driver's container.
2. `driver.transaction()` asks every provider for `settings(driver)` before it sends `BEGIN`, and merges the answers. When two providers name the same setting, the later one wins.
3. Right after `BEGIN` the driver sends one `SELECT set_config(...)` with all of them. The values last until the transaction ends.
4. A statement issued outside a transaction, when there is at least one setting, runs in a transaction of its own that starts the same way.
5. When every provider answers `undefined` or an empty object, nothing is sent and the statement runs as usual.

A nested `transaction()` is a savepoint of the open transaction. It keeps the settings read at `BEGIN` and does not ask the providers again.

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `ConnectionSessionSettings` | `settings(driver): Promise<SessionSettings \| undefined>`: the settings of the current async path on `driver` | None; without a provider nothing is sent | Extend it and register with `@Injectable(ConnectionSessionSettings)`. Several providers may be registered. |
| `Transactions.sessionSettings()` | The merged settings of the current async path, or `undefined` | `driver.Transactions` | Call it to add the settings to a cache key. |
| `SessionSettingsQueryBuilder` | The statement that applies them; its `Settings` hold the names and values | Created by `Transactions` | Not overridden. |
| `SessionSettingsQueryCompiler` | Compiles that builder | `PostgresSessionSettingsCompiler` on PostgreSQL and PGlite. The other SQL drivers register `UnsupportedSessionSettingsCompiler`, which throws `NotSupported` | Register a compiler over the token in the driver's `resolve()` and set `supportedFeatures().sessionSettings`. |

`SessionSettings` is `Readonly<Record<string, string>>`. On PostgreSQL a custom setting needs a dotted name, such as `app.tenant`. Write a list as JSON text.

`driver` is the driver that runs the statement. It can be a [read replica](24-read-replicas.md), because replicas get the settings too.

## Important behaviour

- **A driver without session settings refuses.** When a provider returns settings on SQLite, MySQL or SQL Server, the call throws `NotSupported` and no transaction opens. Check `driver.supportedFeatures().sessionSettings` in a provider that serves several connections, and answer `undefined` where it is not `true`.
- **Every connection asks.** The provider is called for each connection. Compare `driver.Options.Name` when the settings belong to one database.
- **A provider must not wait for its own query.** A query the provider runs asks the provider again. Answer `undefined` for the provider's own reads, or better, run none: read the values from an `AsyncLocalStorage`.
- **A builder asks when it is awaited, not where it was made.** `currentTenant.run(id, () => Invoice.where(...))` returns the builder out of the scope, and the settings are gone when it runs. Pass an `async` callback: `currentTenant.run(id, async () => Invoice.where(...))`.
- **The settings are read once per transaction.** A user or tenant that changes inside the callback does not reach the open transaction.
- **Each statement costs a transaction.** Outside a transaction, one select becomes `BEGIN`, the settings, the select and `COMMIT`. Group the reads of a request in one `transaction()` when the extra round trips matter.
- **Streams read page by page.** With settings in force `stream()` does not hold one cursor open; see [Streams](20-streams.md).
- **The result cache keeps them apart.** Rows read under different settings are never served to each other; see [Query result cache](27-query-result-cache.md).

> [!IMPORTANT]
> An unset setting reads as an empty value. Write policies so that an empty value matches no row, which `whereColumnIsSessionSetting()` does.

## Patterns and antipatterns

```ts
// Don't: the value stays on one pooled connection. The select may use another one, and another request may get this one.
await driver.schema().raw(`SELECT set_config('app.tenant', '${tenant}', false)`);
const invoices = await Invoice.where('Status', 'open');

// Do: register a provider; the select carries the setting by itself.
const invoices = await Invoice.where('Status', 'open');
```

## Examples

### Show each tenant only its own invoices

The provider sends the tenant of the current request, and the migration adds a policy that compares it with a column.

```ts sample
import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@spinajs/di';
import { ConnectionSessionSettings, Migration, OrmDriver, OrmMigration } from '@spinajs/orm';
import type { SessionSettings } from '@spinajs/orm';

export const currentTenant = new AsyncLocalStorage<string>();

@Injectable(ConnectionSessionSettings)
export class TenantSetting extends ConnectionSessionSettings {
  public settings(driver: OrmDriver): Promise<SessionSettings | undefined> {
    const tenant = currentTenant.getStore();

    if (tenant === undefined || driver.supportedFeatures().sessionSettings !== true) {
      return Promise.resolve(undefined);
    }

    return Promise.resolve({ 'app.tenant': tenant });
  }
}

@Migration('default')
export class InvoiceTenantPolicy_2026_03_01_10_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createPolicy('invoices_tenant', 'invoices', (policy) => {
      policy.for('ALL').whereColumnIsSessionSetting('tenant_id', 'app.tenant');
    });
    await connection.schema().rowSecurity('invoices').enable().force();
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().rowSecurity('invoices').noForce().disable();
    await connection.schema().dropPolicy('invoices_tenant', 'invoices').ifExists();
  }
}
```

```ts
// Runs BEGIN, SELECT set_config('app.tenant', 'acme', true), the select, COMMIT.
await currentTenant.run('acme', async () => Invoice.where('Status', 'open'));
```

The application must connect as a role that is not a superuser and has no `BYPASSRLS`, because PostgreSQL skips policies for those roles.

For whole-application tenancy use [`@spinajs/tenancy-orm`](../tenancy-orm/06-row-level-security.md), which ships this provider and writes the policies.

## Related

- [Query builder](05-query-builder.md#conditions-on-session-settings): the conditions that read a setting.
- [Schema builder](09-schema-builder.md#row-level-security-policies): `createPolicy()`, `dropPolicy()` and `rowSecurity()`.
- [Transactions](08-transactions.md): when a transaction begins and what a nested call does.
- [Read replicas](24-read-replicas.md#session-settings-and-row-level-security): settings on a replica.
- [`@spinajs/tenancy-orm`](../tenancy-orm/06-row-level-security.md): tenant isolation built on session settings.
