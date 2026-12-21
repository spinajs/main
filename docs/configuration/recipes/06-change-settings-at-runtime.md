# Change settings at runtime safely

An operator lowers an export limit from an admin screen, or a script turns on maintenance mode. Write the value with `set()`: the configuration checks it against the module's schema first, refuses a bad value without changing anything, and every `@Config` property shows the new value on its next read.

## When to use

- An admin screen or an internal endpoint edits settings while the app runs.
- A script or a test changes one value after boot.
- You want to check user input against the config schema before you store it anywhere.

## What you need

- Packages: `@spinajs/configuration`, `@spinajs/di`
- A schema for the module you change; see [Give your module a validated config section](01-validated-config-section.md). A path that no schema covers is written unchecked.

## Steps

1. Register a schema with the limits of each value.
2. Read the value through `@Config` in the services that use it, never copy it into a field.
3. Write with `configuration.set(path, value)`. Catch `InvalidConfiguration` and show its `violations` to the operator.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { Config, Configuration, InvalidConfiguration, registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const EXPORTS_SCHEMA = {
  $id: 'shop/exports.configuration.schema.json',
  $configurationModule: 'exports',
  type: 'object',
  properties: {
    perHour: { type: 'integer', minimum: 1, maximum: 1000, default: 100 },
    maintenance: { type: 'boolean', default: false },
  },
};

registerConfigurationSchemaAtImport(EXPORTS_SCHEMA);

@Injectable()
export class ExportLimiter {
  @Config('exports.perHour')
  protected PerHour: number;

  @Config('exports.maintenance')
  protected Maintenance: boolean;

  public canExport(doneThisHour: number) {
    return !this.Maintenance && doneThisHour < this.PerHour;
  }
}

export async function updateExportLimit(raw: unknown): Promise<string> {
  const configuration = await DI.resolve(Configuration);
  try {
    // A form sends '250'; the schema coerces it to the integer 250.
    configuration.set('exports.perHour', raw);
    return `limit is now ${configuration.get<number>('exports.perHour')}`;
  } catch (err) {
    if (!(err instanceof InvalidConfiguration)) throw err;
    return err.violations.map((v) => `${v.path}: ${v.message}`).join('\n');
  }
}

async function main() {
  await DI.resolve(Configuration);
  const limiter = DI.resolve(ExportLimiter);

  console.log(await updateExportLimit('250')); // limit is now 250
  console.log(await updateExportLimit(5000)); // exports.perHour: must be <= 1000
  console.log(limiter.canExport(120)); // true: the limiter reads 250
}

void main();
```

## How it works

- `set()` finds the schemas whose `$configurationModule` is at, under or above the path, applies the change to a deep copy of those modules and validates the copy.
- A violation throws `InvalidConfiguration` and nothing is written.
- When the copy passes, the change is applied and the module is validated in place, so defaults and coercion apply to the stored value.
- `@Config` is a getter that calls `get()` on every read, so `ExportLimiter` sees the new limit without a restart.

See [Runtime changes](../06-schema-validation.md#runtime-changes).

## Variations

- **Check without writing.** `check(path, value)` answers the value as the schemas accept it, or throws `InvalidConfiguration`; `checkBranchValues(map)` checks several paths together. Both are members of `FrameworkConfiguration`. Use them to validate a form before you save it to your own store:

  ```ts sample
  import { DI } from '@spinajs/di';
  import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';

  export async function previewSettings(form: Record<string, string>) {
    const configuration = await DI.resolve(Configuration);
    if (!(configuration instanceof FrameworkConfiguration)) return new Map(Object.entries(form));
    // Map { 'exports.perHour' => 250, 'exports.maintenance' => true }
    return configuration.checkBranchValues(new Map(Object.entries(form)));
  }

  void previewSettings({ 'exports.perHour': '250', 'exports.maintenance': 'true' });
  ```

- **Add to an object or a list.** `merge(path, value)` deep-merges into the object at `path`, and concatenates arrays: `merge('exports.formats', ['xlsx'])` appends. It is validated like `set()`.
- **Reload everything.** `await configuration.load()` reads every source again and checks the new tree; a refused tree throws and the previous one stays. See [Load config from a database or remote service](04-load-config-from-a-remote-service.md).
- **Persist edits and expose them over HTTP.** `set()` changes memory only. [`@spinajs/configuration-db-source`](../../configuration-db-source/README.md) stores edited values in a database table and watches it, and [`@spinajs/configuration-http`](../../configuration-http/01-configuration-api.md) serves endpoints to read and edit exposed values.

## Pitfalls

- **Values are lost on restart and on `load()`.** `set()` writes to the in-memory tree only, and `load()` rebuilds it from the sources.
- **`merge()` into a missing key.** It writes nothing when no object is stored at `path`. Use `set()` for a new key.
- **Copies in fields.** A service that copies a value into a field in its constructor or `resolve()` keeps the old value. Read through `@Config`, or `get()` at the moment of use.
- **Config-selected services do not switch.** `@AutoinjectNamedService` resolved its implementation when the consumer was built; changing the name later does not swap it.
- **References stay strings.** A `docker-secret://...` value written with `set()` is not resolved; protocols run only during `load()`.
- **`configure()` hooks run once.** They run at boot, not after `set()` or `load()`. The exception is a `load()` that reads a [package dir registered late](../01-configuration-service.md#a-package-dir-registered-after-the-load).

## See also

- [Schema validation](../06-schema-validation.md)
- [Configuration service](../01-configuration-service.md#reading-and-writing)
- [Configuration branches](../11-configuration-branches.md#checking-values-without-writing-them)
- [Give your module a validated config section](01-validated-config-section.md)
