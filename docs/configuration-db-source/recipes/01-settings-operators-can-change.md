# Keep settings in the database for operators to change

Declare a setting once in code with `@Config(..., { expose: true })`. The package writes it to the `configuration` table with its default, label and limits, and loads the table's values over your config files on every configuration load. An operator changes the row; the app reads the new value after a reload or a restart, with no deploy.

## When to use

- Operators tune values that change more often than you deploy: batch sizes, sender addresses, limits, feature switches.
- An admin screen lists settings with a label, a group and allowed values.
- One build runs in several installations, each with its own values kept in its own database.

## What you need

- Packages: `@spinajs/configuration`, `@spinajs/configuration-db-source`, `@spinajs/orm` and a driver (`@spinajs/orm-sqlite` below).
- A config file that defines `db.Connections` (the database source loads last and reads them).
- The bundled migrations applied with `npx spinajs migrate-up`: they create the `configuration` table on the `default` connection.

## Steps

1. Define the connections in a config file the file source reads, for example `config/db.json`. The package uses the `default` connection, which is the one `db.DefaultConnection` names.

```json
{
  "db": {
    "DefaultConnection": "app",
    "Connections": [{ "Driver": "orm-driver-sqlite", "Name": "app", "Filename": "./app.sqlite" }]
  }
}
```

2. Run `npx spinajs migrate-up` before the app starts. The `Orm` refuses to resolve while a migration is pending, and without the table nothing is written or loaded.

3. Declare the setting with `expose: true`. `exposeOptions.type` decides how the value is stored and read back; `group`, `label`, `description` and `meta` are for the admin screen.

4. To change the value, update the row's `Value` and reload the configuration. Each reload runs every source again, the database source last, so the row wins over the file value.

```ts sample
import { DI } from '@spinajs/di';
import { Config, Configuration } from '@spinajs/configuration';
import { DbConfig, SHARED_SCOPE } from '@spinajs/configuration-db-source';

export class OrderExportJob {
  @Config('orders.export.batchSize', {
    defaultValue: 500,
    expose: true,
    exposeOptions: {
      type: 'number',
      group: 'orders',
      label: 'Export batch size',
      description: 'Orders sent to the ERP per request',
      meta: { min: 50, max: 5000 },
    },
  })
  protected BatchSize: number;

  public batches(orderIds: number[]): number[][] {
    const result: number[][] = [];
    for (let i = 0; i < orderIds.length; i += this.BatchSize) {
      result.push(orderIds.slice(i, i + this.BatchSize));
    }
    return result;
  }
}

export async function setExportBatchSize(size: number): Promise<void> {
  const row = await DbConfig.where('Slug', 'orders.export.batchSize').where('Scope', SHARED_SCOPE).first();
  if (!row) {
    throw new Error('orders.export.batchSize is not in the configuration table yet');
  }

  row.Value = size;
  await row.update();

  const configuration = await DI.resolve(Configuration);
  await configuration.load();
}
```

On the first start the row is inserted with `Value` `'500'`. After `setExportBatchSize(1000)`, `batches()` cuts the list into chunks of 1000.

## How it works

Two parts of the package work on the same table:

- **Writing.** When the `Orm` resolves and the table exists, `DbConfigSourceBotstrapper` inserts one row per exposed option with `InsertOrIgnore`, then rewrites the row's metadata (`Group`, `Label`, `Description`, `Meta`, `Type`, `Required`) where the code changed it. `Value`, `Default` and `Watch` are never rewritten, so an operator's change to them survives every deploy. Options registered later (a lazily imported service) are written as they register. See [Exposing options](../02-exposing-options.md).
- **Reading.** `ConfiguratioDbSource` is a configuration source with `Order` `999`, after the file sources. On every `Configuration.load()` it selects the rows whose `Exposed` flag is set, converts each `Value` by its `Type` and sets it at the path in `Slug`. See [Database configuration source](../01-database-source.md).

```mermaid
sequenceDiagram
  participant Code as @Config(expose)
  participant B as DbConfigSourceBotstrapper
  participant T as configuration table
  participant S as ConfiguratioDbSource
  participant C as Configuration
  Code->>B: option registered
  B->>T: INSERT OR IGNORE row, sync metadata
  Note over T: an operator changes Value
  C->>S: load()
  S->>T: SELECT exposed rows
  S-->>C: values at their Slug paths
```

## Variations

- **Apply a change without a reload.** Add `watch: true` to `exposeOptions`; see [Apply a changed setting without a restart](02-apply-changes-without-restart.md).
- **Edit settings over HTTP.** [`@spinajs/configuration-http`](../../configuration-http/README.md) serves list and update endpoints for the table, validates writes against `meta` and handles `type: 'file'` uploads ([File entries](../05-file-entries-and-validators.md)).
- **Options known only at run time.** Register `{ path, options }` values under `__configuration_property__` yourself, one per mail channel or plugin; see [Option registry](../02-exposing-options.md#option-registry-expose-options-without-a-decorator).
- **Settings an installation fixes in its config file.** List their paths in `configuration_db_source.fileWins`: where a file sets the value, the row is ignored. See [Paths a config file keeps](../01-database-source.md#paths-a-config-file-keeps).
- **A separate settings database.** `configuration_db_source.connection` and `configuration_db_source.table` move the read to another connection or table. Writing exposed options still goes to `configuration` on `default`, so this suits a table you fill yourself; see [Read settings from a dedicated configuration database](../01-database-source.md#read-settings-from-a-dedicated-configuration-database).
- **A guarded table.** `@spinajs/authz` can guard `DbConfig`: the package's own queries run as `SYSTEM` and pass; see [Running under authz](../06-running-under-authz.md).

## Pitfalls

- **`group` is not part of the path.** `@Config('retries', { exposeOptions: { group: 'mailer', ... } })` reads `retries`. Put the full path in the first argument.
- **Leave out `exposeOptions.type` and the insert fails.** `Type` is `NOT NULL`: the error is logged and the option keeps its `defaultValue`.
- **A new `defaultValue` does not change running installations.** It reaches only rows inserted from then on; an existing row keeps its `Value` and `Default`. Write both yourself, in a migration, when existing installations must change.
- **Write values in their stored form when you bypass the model.** A static `DbConfig.update({ Value: '1' })` on a boolean row reads back as `false`: booleans are stored as `'true'` and `'false'`. Assigning to a loaded row, as above, converts for you. See [Entry types](../04-entry-types-and-converter.md).
- **A missing table loads nothing.** When the table does not exist yet, the source logs a warning and the app runs on file values. Run `migrate-up` before the start, not after it.
- **Clearing `Exposed` hides the row.** The source skips it and the file value applies again.

## See also

- [Exposing options](../02-exposing-options.md)
- [Database configuration source](../01-database-source.md)
- [Entry types and the value converter](../04-entry-types-and-converter.md)
- [`@spinajs/configuration`: injecting config values](../../configuration/07-injecting-config-values.md)
- [ORM migrations](../../orm/10-migrations.md)
