# Database configuration source

`ConfiguratioDbSource` reads the `configuration` table and merges every row with `Exposed` set into the configuration, at the path stored in `Slug`: a shared row into the shared tree, a row of a branch into that branch ([Rows of a branch](#rows-of-a-branch)). It loads last, so a database value overrides the same key from config files, except at the paths you list in [`fileWins`](#paths-a-config-file-keeps).

## How it works

1. `FrameworkConfiguration` resolves every `ConfigurationSource` with `Array.ofType(ConfigurationSource)` and sorts them by `Order`. `ConfiguratioDbSource.Order` is `999`, so it runs after the file sources (`Order` `1`).
2. `ConfiguratioDbSource.Load(configuration)` reads `configuration_db_source` and fills each missing key from the schema defaults `{ connection: 'default', table: 'configuration' }`: the boot check that would fill them runs only after every source loaded. When the table or the connection (`default` read as `db.DefaultConnection`) differs from `DbConfig`'s and an option declared so far has `expose` set, it throws, which fails the `Configuration` resolve. An option declared later, by a class imported from `system.dirs`, is refused by the bootstrapper when it registers, so the import that declares it throws: `configuration_db_source reads table app_settings on connection config-db, but the exposed options ( app.flag ) are written to and watched in table configuration on connection app, where the DbConfig model is: drop configuration_db_source.table and .connection, or expose nothing`.
3. `Connect()` reads `db.Connections` from what earlier sources loaded. It throws when the key is missing.
4. `Connect()` turns the name `default` into the value of `db.DefaultConnection`, then finds the entry whose `Name` matches. It throws when none matches.
5. When `Orm` is already resolved (`DI.has(Orm)`), `Connect()` takes `Orm.Connections.get(name)` and pings it. A failed ping only logs a warning.
6. Otherwise `Connect()` checks the driver is registered (`DI.check(Driver)`), resolves it with the connection options and calls `connect()`. On failure it calls `disconnect()` and throws. `Load()` closes this connection again once it has read the rows.
7. `CheckTable()` looks for the table in the connection's `Database`, where `DbConfig` reads and writes: `schema().tableInfo(table, Database)` when `Database` is set (on SQLite, an attached database of that name), `schema().tableExists(table)` when it is not. A missing table logs a warning: run the migration first. On SQLite with `Database` naming an attached database, attach it on every handle or use `Pool.Max: 1`: read handles do not see an attachment made on the writer, so with a file database and the default pool the source finds no table and loads nothing.
8. `Load()` selects every row of the table, qualified with the connection's `Database` when it is set, and keeps the rows whose `Exposed` value is truthy. The filter runs in memory, so it works for any boolean storage. It also drops, with a warning, a row whose `Scope` is not valid or whose `Slug` starts with `$branches`, and a row a config file [keeps out](#paths-a-config-file-keeps).
9. `DbConfigValueConverter.fromDB()` converts each `Value` according to the row's `Type` column. See [Entry types](04-entry-types-and-converter.md). A row whose text cannot be converted, such as a `json` row that is not valid JSON, is logged and skipped.
10. `Load()` checks the shared rows of each section together against the configuration schemas. When they refuse the section, it checks its rows one at a time, in `Id` order, and skips a row they refuse. See [Important behaviour](#important-behaviour).
11. `Load()` returns an object built with `_.set(result, row.Slug, row.Value)` for each shared row it kept, and `_.set(result, ['$branches', row.Scope, ...path of row.Slug], row.Value)` for a row of a branch. `FrameworkConfiguration` merges it into the config.

Every failure in steps 3 to 8 is logged on the `configuration-db-source` channel and the source returns `{}`. `Load()` throws only in step 2 and in step 10 when a configuration schema of a row's module fails to compile, for example one with a `default` at its root in strict mode. Each fails the `Configuration` resolve; such a schema would fail it later anyway.

```mermaid
sequenceDiagram
  participant C as FrameworkConfiguration
  participant F as File sources (Order 1)
  participant S as ConfiguratioDbSource (Order 999)
  participant O as Orm / driver
  participant DB as configuration table
  C->>F: Load()
  F-->>C: db.Connections, configuration_db_source, ...
  C->>S: Load(configuration)
  S->>O: Connect(): Orm connection, or a new driver connection
  S->>DB: schema().tableInfo(table, Database), or tableExists(table) without Database
  S->>DB: SELECT * FROM [Database.]table
  DB-->>S: rows
  S->>S: keep Exposed rows, fromDB(Value, Type), skip and log an unreadable one
  S->>C: violationsAdded(section, its shared rows)
  C-->>S: none: every row of the section is kept
  S->>C: otherwise per row: violationsAdded(Slug, Value, rows kept so far)
  C-->>S: violations, a refused row is skipped and logged
  S-->>C: { [Slug]: Value }
```

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `configuration_db_source.connection` | `string` | `'default'` | `'default'` or a `Name` from `db.Connections` | Connection the source reads from. `'default'` means the value of `db.DefaultConnection`. |
| `configuration_db_source.table` | `string` | `'configuration'` | any table name | Table the source reads from. |
| `configuration_db_source.fileWins` | `string[]` | `[]` | configuration paths | Paths at which a value of a config file beats the row. See [Paths a config file keeps](#paths-a-config-file-keeps). |
| `db.Connections` | `IDriverOptions[]` | none | ORM connection options | Must come from a source with `Order` lower than `999`. |
| `db.DefaultConnection` | `string` | none | a `Name` from `db.Connections` | Used when `configuration_db_source.connection` is `'default'`. |

`connection` and `table` affect the load path only. Exposing and watching always use the `DbConfig` model, bound to the `configuration` table on the `default` connection, so the boot refuses another table or connection while an option is exposed (step 2). With nothing exposed, the source reads the other table as a read-only store.

```js
// config/db.js, loaded by the file source before the db source runs
export default {
  configuration_db_source: {
    connection: 'default',
    table: 'configuration',
  },
  db: {
    DefaultConnection: 'sqlite',
    Connections: [
      {
        Driver: 'orm-driver-sqlite',
        Name: 'sqlite',
        Filename: './app.sqlite',
      },
    ],
  },
};
```

## Schema

### `configuration`

Created by the migration `configuration_db_source_2022_02_08_01_13_00` on the `default` connection, with a unique index `configuration_unique_slug` on `Slug`.

| Column | Type | Meaning |
| --- | --- | --- |
| `Id` | `int`, primary key, auto increment | Row id. |
| `Slug` | `string(64)`, not null, unique per `Scope` | Config path, the same string passed to `@Config()` and `Configuration.get()`. |
| `Value` | `text` | Current value in canonical text form, converted by `Type`. |
| `Default` | `text` | The `defaultValue` declared in code when the row was inserted, in canonical text form. Later starts keep it. |
| `Required` | `boolean`, default `0` | Copied from `@Config({ required })`. Informational. |
| `Exposed` | `boolean`, not null, default `0` | Only rows with this flag reach the configuration. |
| `Watch` | `boolean`, not null, default `0` | Copied from `exposeOptions.watch` when the row was inserted; later starts keep it. The watch poll reads the rows with this flag, see [Watching options](03-watching-options.md). |
| `Group` | `string(32)` | Display grouping for admin UIs. Not part of the path. |
| `Label` | `string(64)` | Human-readable name. |
| `Description` | `string(256)` | Help text. |
| `Environment` | `string(32)` | Not read by any shipped code. Free for your own source, see [Custom configuration source](07-custom-configuration-source.md). |
| `Meta` | `text` (JSON) | `exposeOptions.meta`: `min`, `max`, `minDate`, `maxDate`, `oneOf`, `manyOf`, `file`. |
| `Type` | `enum`, not null | One of the 15 entry types, see [Entry types](04-entry-types-and-converter.md). |
| `Scope` | `string(100)`, not null, default `shared` | `shared`, or the configuration branch of the row. Added by `configuration_db_source_2026_11_26_00_00_00`, which also replaces the unique index on `Slug` by `configuration_unique_slug_scope` on `(Slug, Scope)`. See [Rows of a branch](#rows-of-a-branch). |

The migration's `down()` drops the `configuration` table.

### `DbConfig` model

`DbConfig<T = unknown>` maps the table with `@Connection('default')` and `@Model('configuration')`. `Value` and `Default` carry `@DbConfigValue('Type')`, `Meta` carries `@Json()`. Use it to read or write rows from code; [`@spinajs/configuration-http`](../configuration-http/README.md) uses it for its endpoints.

## Paths a config file keeps

By default a row beats the config files. List a path in `configuration_db_source.fileWins` to turn that round for it: when a config file of the application sets the value, its row is ignored; when none does, the row applies as usual.

```js
// config/panel.js
export default {
  configuration_db_source: { fileWins: ['mail.smtp', 'exports.perHour'] },
  mail: { smtp: { host: 'smtp.internal' } },
};
```

Here `mail.smtp.host` stays `smtp.internal` whatever its row holds. A row of `mail.smtp.port` or `exports.perHour` applies, because no file sets them.

- **What counts as set by a file** is [`Configuration.originOf(path) === 'file'`](../configuration/01-configuration-service.md#where-a-value-comes-from): a config file of the application, also when its value equals the one in the row. A default of a package or a schema does not count.
- **A listed section covers the keys below it**, each on its own: with `mail.smtp` listed, only the keys a file sets are kept.
- **A section the file gives as a reference** (`smtp: 'aws-parameters://...'`) is one value while the source loads, so every row below it is ignored at the start. The poll sees the keys the reference gave and applies a watched row of any other key.
- **A row is taken or ignored as a whole.** A `json` row of `mail.smtp` is ignored when `mail.smtp` or a key below it is listed and a file sets that path, also when the row holds other keys.
- **Every scope follows the rule.** A [row of a branch](#rows-of-a-branch) is ignored too when a file sets the shared value. A value set only in the [branch files](../configuration/03-config-files.md) does not keep a row out.
- **The poll and late registrations follow it too.** At every load the source logs one warning per ignored row whose `Value` differs from its `Default`, so not for the rows the [sweep](02-exposing-options.md) inserted and nobody edited. The [poll](03-watching-options.md) logs nothing.
- **A value your code writes with `set()` or `merge()` at such a path comes from the file no more**, so the next poll applies the row. The lock is back after the next `Configuration.load()`.

## Show where a setting comes from

A settings page that says "default", "config file" or "panel" needs the row next to [`originOf()`](../configuration/01-configuration-service.md#where-a-value-comes-from). The origin alone names the layer that wrote last: the source also loads rows nobody edited, and the poll writes with `set()`.

```ts sample
import { Configuration } from '@spinajs/configuration';
import { DbConfig, isConfigValueEqual } from '@spinajs/configuration-db-source';

export function labelOf(configuration: Configuration, row: DbConfig): 'file' | 'panel' | 'default' {
  if (configuration.originOf(row.Slug) === 'file') return 'file';
  return isConfigValueEqual(row.Value, row.Default) ? 'default' : 'panel';
}
```

| Situation | `originOf()` | Label |
| --- | --- | --- |
| A config file sets the value and [`fileWins`](#paths-a-config-file-keeps) lists the path | `file` | file: lock the field |
| Nobody edited the row, from the second start on | `ConfiguratioDbSource` | default |
| Nobody edited the row, the option was registered after the sweep | `runtime` | default |
| Edited, then polled | `runtime` | panel |
| Edited, then restarted | `ConfiguratioDbSource` | panel |

- **`file` is a lock only for a path in `fileWins`.** At any other path the row takes over at the next load, or at the next poll when it is watched.
- **An edit the application has not read yet** is labelled `panel` too, unless a file sets the value. A row that is not watched waits for a restart or `Configuration.load()`.
- **An edit back to the default value** is labelled `default`.

## Rows of a branch

The `Scope` column (migration `configuration_db_source_2026_11_26_00_00_00`) is `shared` for the shared configuration, or a [configuration branch](../configuration/11-configuration-branches.md) name such as `region:eu`. A slug is unique per scope. The source gives the rows of a branch under `$branches`, so they are checked and served like branch values of any source. A row whose `Scope` is neither `shared` nor a lower-case branch name, or whose `Slug` starts with the reserved key `$branches`, is ignored with a warning; the watch poll warns once per scope and slug.

The exposed-option sync reads shared rows only. The watch poll applies a watched row of a branch with `setBranch`; other branch rows change with a reload.

Upgrading: run the migration with the deploy; with `db.MigrationCheck` `fail` the application does not start before it ran. Write branch rows only once every replica runs this release. Before a rollback, run `down`: it deletes the branch rows.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Database source | `ConfigurationSource` (list, resolved with `Array.ofType`), `@Singleton`; registered at import by `@Injectable(ConfigurationSource)` | `ConfiguratioDbSource` | none shipped; file sources and `StaticConfigurationSource` from `@spinajs/configuration` sit in the same list | Subclass and override `Load()`, `Connect()`, `CheckTable()` or `Order`; `DI.unregister(ConfiguratioDbSource)` to drop the default. See [Custom configuration source](07-custom-configuration-source.md). |
| Table migration | `@Migration('default')`, picked up by the ORM migration runner | `configuration_db_source_2022_02_08_01_13_00` (the table), `configuration_db_source_2026_11_26_00_00_00` (the `Scope` column) | none | Write your own `OrmMigration` for another connection or table name, see the example below. |
| Row model | `@Model('configuration')` on `@Connection('default')` | `DbConfig` | none | Not replaceable: the bootstrapper and `@spinajs/configuration-http` import it directly. |
| Value conversion | `DbConfigValueConverter`, `@Singleton`, registered under itself at import, resolved by class | `DbConfigValueConverter` | none | `DI.register(MyConverter).as(DbConfigValueConverter)`. See [Custom value converter](08-custom-value-converter.md). |

## Important behaviour

- **Without the table nothing loads.** The ORM needs the configuration, so the first `Configuration` load runs before `Orm` resolves, and neither of them creates the table. Until `npx spinajs migrate-up` has run, the source logs a warning and gives no values.
- **The source may open its own connection.** When `Orm` is not resolved yet, `Connect()` creates a driver connection of its own, which `Load()` closes after reading. With SQLite `Filename: ':memory:'` that connection is a different, empty database.
- **`onLoad()` is too late.** `FrameworkConfiguration` merges `onLoad()` after all sources ran. Put `db.Connections` in a config file or a `StaticConfigurationSource` with a lower `Order`.
- **Partial options are completed.** Schema defaults are applied only after all sources ran, so `Load()` fills them in itself: `{ table: 'app_settings' }` reads from the `default` connection.
- **Database wins, unless you list the path.** The source loads last, and a later source overrides earlier ones for the same key. [`fileWins`](#paths-a-config-file-keeps) lists the exceptions.
- **A refused row is skipped, not fatal.** A row whose value the registered configuration schemas refuse does not reach the configuration, so the boot goes on with the value from the config files, or the schema default. The source logs `configuration row <Slug> refused: <violation>`, for example `configuration row heatpump.limit refused: heatpump.limit must be <= 25`, on the `configuration-db-source` channel. Correct the row in the database and restart, or call `Configuration.load()`.
- **The rows of one section are checked together first.** The shared rows under one root key are checked as a whole against the configuration the earlier sources loaded. With `min: 10, max: 20` in a file and a schema that wants `max >= min`, the rows `min = 30` and `max = 40` both load, in any order. Only when the whole adds a violation are the rows of that root checked one at a time, in `Id` order, each over the rows already kept. A wrong row is then dropped alone, but two rows that are valid only together can lose one or both: with a third row that is wrong, `min = 30` is refused because `max` is still `20`. Put such values in one `json` row when they must not be split. A row is refused only for a violation it adds: a module that is incomplete until `onLoad()` fills it does not get its rows refused. A row no schema covers is merged unchecked.
- **An unreadable row is skipped too.** When the text of a row cannot be read as its `Type`, the source logs `configuration row <Slug> (<Scope>) cannot be read as <Type>, skipped` with the error, and the other rows load. A shared row leaves the value of the config files or the schema default, a row of a branch leaves the shared value. When code exposes that option, each start also logs `Failed to persist exposed config options to db` until the row is corrected.
- **A reference is loaded after the rows.** A `string` row with a `Value` such as `aws-secrets://prod/mail` is text to this source. `Configuration` loads it, like the references in config files, once every source ran, and [refuses the whole load](../configuration/05-config-var-protocols.md), so the boot, when that fails. Skipping covers what the source reads, not what a reference points to. The schemas check a row with the text of the reference, so a key whose schema refuses references cannot take one from a row; put it in a config file. Keep `Watch` off for a row that holds a reference: the [poll](03-watching-options.md#important-behaviour) does not load it.
- **`Group` is not a path segment.** A row with `Slug: 'mailer.from'` and `Group: 'mailer'` is read at `mailer.from`, never at `mailer.mailer.from`.
- **Hidden rows stay hidden.** A row with `Exposed` = `0` is never loaded, even when its `Slug` matches a `@Config` option.
- **Reload rereads.** `Configuration.load()` runs every source again, this one included.

## Best practices

- Keep the configuration table on the `default` connection unless you only need read-only loading. `expose` and `watch` always write through `DbConfig` on `default`, and an exposed option makes the boot refuse another table or connection.
- Run [`npx spinajs migrate-up`](../orm/31-running-migrations.md#deploying-migrations) before the app starts: the bundled migration creates the table, and the `Orm` refuses to resolve while it is pending.
- Read exposed values through `@Config` or `Configuration.get()`, not through `DbConfig` queries: the configuration already holds the converted value.

## Patterns and antipatterns

```ts
// Don't: onLoad() is merged after every source, so the db source never sees the connection
class AppConfig extends FrameworkConfiguration {
  protected onLoad() {
    return { db: { DefaultConnection: 'sqlite', Connections: [/* ... */] } };
  }
}

// Do: a source that loads before the db source (Order lower than 999)
DI.register(StaticConfigurationSource({ db: { DefaultConnection: 'sqlite', Connections: [/* ... */] } }, 0)).as(ConfigurationSource);
```

## Examples

### Read settings from a dedicated configuration database

The application data lives on `app`; settings live in `config-db`, in a table named `app_settings`. The bundled migration only creates `configuration` on `default`, so this migration creates the custom table.

```ts sample
import { DI } from '@spinajs/di';
import { ConfigurationSource, StaticConfigurationSource } from '@spinajs/configuration';
import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';
import '@spinajs/configuration-db-source';

DI.register(
  StaticConfigurationSource(
    {
      configuration_db_source: { connection: 'config-db', table: 'app_settings' },
      db: {
        DefaultConnection: 'app',
        Connections: [
          { Driver: 'orm-driver-sqlite', Name: 'app', Filename: './app.sqlite' },
          { Driver: 'orm-driver-sqlite', Name: 'config-db', Filename: './config.sqlite' },
        ],
      },
    },
    0,
  ),
).as(ConfigurationSource);

@Migration('config-db')
export class CreateAppSettingsTable extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('app_settings', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Slug', 64).notNull();
      table.text('Value');
      table.text('Default');
      table.boolean('Required').default().value(0);
      table.boolean('Exposed').notNull().default().value(0);
      table.boolean('Watch').notNull().default().value(0);
      table.string('Group', 32);
      table.string('Label', 64);
      table.string('Description', 256);
      table.string('Environment', 32);
      table.text('Meta');
      table.enum('Type', ['number', 'file', 'float', 'string', 'json', 'date', 'datetime', 'time', 'boolean', 'time-range', 'date-range', 'datetime-range', 'range', 'oneOf', 'manyOf']).notNull();
    });

    await connection.index().unique().table('app_settings').name('app_settings_unique_slug').columns(['Slug']);
  }

  public async down(_connection: OrmDriver): Promise<void> {
    return;
  }
}
```

The source reads `Slug`, `Value`, `Type`, `Exposed` and, when the table has it, `Scope` (a row without one is shared). The other columns mirror the bundled migration, so rows look the same in both tables.

### Seed a setting from a script

```ts sample
import { DbConfig } from '@spinajs/configuration-db-source';

export async function seedSupportEmail(): Promise<void> {
  await DbConfig.insert({
    Slug: 'support.email',
    Value: 'support@example.com',
    Type: 'string',
    Group: 'support',
    Label: 'Support e-mail',
    Exposed: true,
  });
}
```

After the next `Configuration.load()`, `Configuration.get('support.email')` returns `'support@example.com'`.

## Related

- [Exposing options](02-exposing-options.md): how rows get created from `@Config` declarations.
- [Entry types and the value converter](04-entry-types-and-converter.md): how `Value` text becomes a typed value.
- [`@spinajs/configuration`](../configuration/README.md): source ordering and `StaticConfigurationSource`.
- [Running ORM migrations](../orm/31-running-migrations.md): how `@Migration` classes run and how `migrate-up` applies them.
