# Custom value converter

`DbConfigValueConverter` turns `Value` text into typed values and back for every part of the package. Register a subclass in its place to change a stored format or a read type once, for the source, the bootstrapper, the watch poll and the `DbConfig` model together.

## How it works

1. `DbConfigValueConverter` is a `@Singleton` class, registered under itself by `@Injectable()` when the package loads. It is not registered under another token; callers resolve it by class.
2. `ConfiguratioDbSource` and `DbConfigSourceBotstrapper` get it with `@Autoinject(DbConfigValueConverter)`, when they are first resolved.
3. The ORM resolves it for every `@DbConfigValue` column with `connection.Container.resolve(DbConfigValueConverter)`, when `Orm` sets up model descriptors. It attaches a decorator's converter only when the class is registered in DI, hence the `@Injectable()`: without it `DbConfig` writes and reads `Value` and `Default` unconverted.
4. `DI.register(MyConverter).as(DbConfigValueConverter)` makes each of those resolves return `MyConverter`: DI resolves the last class registered under a key.
5. The registration must run before the first of these resolves: before `Configuration` resolves (source), before bootstrappers run (bootstrapper), before `Orm` resolves (model).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Value converter | class `DbConfigValueConverter`, `@Singleton`, registered under itself at import, resolved by class | `DbConfigValueConverter extends UniversalValueConverter` (`@spinajs/orm`) | none shipped | `DI.register(MyConverter).as(DbConfigValueConverter)` at module load, before the app starts. |

Methods meant for overriding:

| Method | Called by | Contract |
| --- | --- | --- |
| `toDB(value, model, column, options)` | bootstrapper (each `defaultValue`), `DbConfig` model writes, static `DbConfig.insert()` | Return the text to store, or `null`/`undefined` unchanged. Read the type from `model[options.TypeColumn]`; `model` is `undefined` for static inserts. |
| `fromDB(value, raw, options)` | source (raw rows), `DbConfig` model reads, watch poll | Return the typed value. Read the type from `raw[options.TypeColumn]`. Return `null`, `undefined` and `''` unchanged. |

Call `super.toDB()` / `super.fromDB()` for every type you do not change. The base class handles the config-only types (`oneOf`, `manyOf`, `file`, `range`, `*-range`) and passes the rest to `UniversalValueConverter`. A `datetime` and each end of a `datetime-range` go through the ORM's datetime helpers `toInstant()` and `instantFromDb()`, as `UniversalValueConverter` does for `datetime`.

### Value converter: custom implementation

The default `fromDB()` reads `datetime` and `datetime-range` values as instants in UTC, so their `hour` and `toFormat()` give UTC clock time. A shop that shows its maintenance window in its own zone reads them in that zone instead. This converter changes the read side only: stored text stays ISO 8601 in UTC, and the instants, and so `isConfigValueEqual()`, are the same in any zone.

```ts sample
import { DateTime } from 'luxon';
import { DI } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { IUniversalConverterOptions } from '@spinajs/orm';
import { DbConfigValueConverter } from '@spinajs/configuration-db-source';

const SHOP_ZONE = 'Europe/Warsaw';

export class ShopZoneDbConfigValueConverter extends DbConfigValueConverter {
  public fromDB(value: any, raw: any, options: IUniversalConverterOptions): any {
    const parsed = super.fromDB(value, raw, options);

    switch (raw[options.TypeColumn]) {
      case 'datetime':
        return DateTime.isDateTime(parsed) ? parsed.setZone(SHOP_ZONE) : parsed;
      case 'datetime-range':
        return Array.isArray(parsed) ? parsed.map((x: DateTime | null) => x?.setZone(SHOP_ZONE) ?? null) : parsed;
      default:
        return parsed;
    }
  }
}

// at module load, before Configuration, bootstrappers and Orm are resolved
DI.register(ShopZoneDbConfigValueConverter).as(DbConfigValueConverter);

export class MaintenanceWindow {
  @Config('maintenance.window', {
    expose: true,
    exposeOptions: { type: 'datetime-range', group: 'maintenance', label: 'Next maintenance window', watch: true },
  })
  protected Window: DateTime[] | null;

  public banner(): string {
    if (!this.Window || this.Window.length !== 2) {
      return '';
    }
    const [start, end] = this.Window;
    return `Maintenance ${start.toFormat('dd.MM HH:mm')} - ${end.toFormat('HH:mm')}`;
  }
}
```

## Important behaviour

- **Register early or not at all.** A source, bootstrapper or connection that already resolved the converter keeps the old instance for the life of the process.
- **One converter for all.** The replacement applies to every `@DbConfigValue` column, including those on your own models.
- **The type set is closed.** `ConfigurationEntryType` and the migration's `Type` enum list 15 types. A new type name needs your own migration widening the enum, and `exposeOptions.type` will not type-check it.
- **`toDB()` runs on loose input.** `@spinajs/configuration-http` hands over raw request values (ISO strings, numeric strings, `'1'`/`'0'`). An override must accept them as the base class does.
- **Stored text is shared state.** Changing the format `toDB()` writes makes existing rows unreadable unless `fromDB()` still understands the old form.

## Best practices

- Change the read side (`fromDB()`) when you only need another runtime type; the stored text stays portable.
- Keep `toDB()` and `fromDB()` symmetric: `fromDB(toDB(x))` must give back an equal value under `isConfigValueEqual()`, or the watch poll sees a change on every tick.
- Put the registration in the module that declares the converter, and import that module first.

## Patterns and antipatterns

```ts
// Don't: register after startup; the source and the ORM keep the old converter
await DI.resolve(Orm);
DI.register(ShopZoneDbConfigValueConverter).as(DbConfigValueConverter);

// Do: register at module load, before anything resolves Configuration or Orm
DI.register(ShopZoneDbConfigValueConverter).as(DbConfigValueConverter);
```

## Examples

### Accept comma-separated lists for `manyOf`

Operators editing rows by hand write `pl,en` instead of `["pl","en"]`. This converter reads both forms and always writes JSON.

```ts sample
import { DI } from '@spinajs/di';
import { IUniversalConverterOptions } from '@spinajs/orm';
import { DbConfigValueConverter } from '@spinajs/configuration-db-source';

export class LenientDbConfigValueConverter extends DbConfigValueConverter {
  public fromDB(value: any, raw: any, options: IUniversalConverterOptions): any {
    if (raw[options.TypeColumn] === 'manyOf' && typeof value === 'string' && !value.trim().startsWith('[')) {
      return value
        .split(',')
        .map((x) => x.trim())
        .filter((x) => x.length > 0);
    }
    return super.fromDB(value, raw, options);
  }
}

DI.register(LenientDbConfigValueConverter).as(DbConfigValueConverter);
```

## Related

- [Entry types and the value converter](04-entry-types-and-converter.md): the default text form of every type.
- [Custom configuration source](07-custom-configuration-source.md): `this.Converter` in a source subclass.
- [ORM converters and hydration](../orm/04-converters-and-hydration.md): how column converters are resolved and called.
