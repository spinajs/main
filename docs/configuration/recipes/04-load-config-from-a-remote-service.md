# Load config from a database or remote service

Some settings live outside the repository: in a settings service, a key-value store or a database table that operators edit. Write a configuration source: it returns part of the tree at boot, after the config files, and the rest of the app reads the values like any file value.

## When to use

- Operators change settings in a central service, and the app reads them at startup.
- The source needs values from the config files first (a URL, a connection name, credentials).
- A value from the remote store must override what the files say.

## What you need

- Packages: `@spinajs/configuration`, `@spinajs/di`
- For a database table with runtime editing, use [`@spinajs/configuration-db-source`](../../configuration-db-source/README.md) instead of writing your own.

## Steps

1. Put what the source needs in a config file:

```js
// config/settings.js
export default {
  settings: { serviceUrl: 'https://settings.internal/api/shop', required: false },
};
```

2. Extend `ConfigurationSource`. `Order` sets the load position: the file sources have `1`, so `10` runs after them and wins over them.
3. In `Load(configuration)`, read what you need from the `configuration` argument, fetch, and return only the sections the source owns.
4. Decide what happens when the service is down: return `{}` for optional settings so the app still boots, or throw to stop the boot.
5. Register the class with `@Injectable(ConfigurationSource)` and import its module before the configuration resolves.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { Configuration, ConfigurationSource, IConfigLike } from '@spinajs/configuration';

@Injectable(ConfigurationSource)
export class SettingsServiceSource extends ConfigurationSource {
  public get Order() {
    return 10;
  }

  public async Load(configuration: Configuration): Promise<IConfigLike> {
    const url = configuration.get<string>('settings.serviceUrl');
    const required = configuration.get<boolean>('settings.required', false);
    const empty: Record<string, unknown> = {};
    if (!url) return empty as IConfigLike;

    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (!response.ok) throw new Error(`settings service answered ${response.status}`);
      const remote = (await response.json()) as Record<string, unknown>;
      const owned = Object.entries(remote).filter(([section]) => section === 'checkout' || section === 'features');
      return Object.fromEntries(owned) as IConfigLike;
    } catch (err) {
      if (required) throw err;
      console.warn(`settings service unavailable, using file values: ${(err as Error).message}`);
      return empty as IConfigLike;
    }
  }
}

async function main() {
  const configuration = await DI.resolve(Configuration);
  console.log(configuration.get<boolean>('features.newCheckout', false));
}

void main();
```

Register a [schema](01-validated-config-section.md) for `checkout` and `features`: remote values are checked like file values, and a bad one stops the boot with a readable error.

## How it works

- At boot, `FrameworkConfiguration` resolves every class registered under `ConfigurationSource`, sorts them by `Order` and calls `Load()` on each, in order.
- The `configuration` argument holds everything merged so far, so a source with a higher `Order` can read what the files set.
- The returned object is deep-merged into the tree: scalars from the later source win, arrays replace, except the composed lists such as `system.dirs.*`.
- After all sources, protocols run and the schemas check the whole tree. An exception thrown by `Load()` rejects the boot.

See [Custom configuration sources](../04-custom-configuration-sources.md) for the merge rules and the `Order` table.

## Variations

- **Reload on a signal.** `load()` calls `Load()` of every source again and checks the new tree. A refused tree throws `InvalidConfiguration` and the previous one stays:

  ```ts
  process.on('SIGHUP', () => {
    configuration.load().catch((err) => console.error('reload refused', err));
  });
  ```

  `@Config` properties show the new values on their next read. Values written with `set()` are lost, and `configure()` hooks do not run again, except when the reload reads a [package dir registered late](../01-configuration-service.md#a-package-dir-registered-after-the-load).

- **Load a source after boot.** `await configuration.mergeSource(SettingsServiceSource)` loads one source into the running configuration and keeps it for later `load()` calls. Its references (`docker-secret://...`) resolve on the next `load()`.
- **Values from code, no network.** `StaticConfigurationSource(values, order)` builds a source from an object, or from a function called on every `load()`:

  ```ts sample
  import { DI } from '@spinajs/di';
  import { Configuration, ConfigurationSource, StaticConfigurationSource } from '@spinajs/configuration';

  async function main() {
    DI.register(StaticConfigurationSource(() => ({ build: { commit: process.env.GIT_SHA ?? 'local' } }), 50)).as(ConfigurationSource);

    const configuration = await DI.resolve(Configuration);
    console.log(configuration.get<string>('build.commit'));
  }

  void main();
  ```

- **Values for a region or another named group.** Return them under `$branches` beside the shared keys; see [Serve region-specific values with branches](08-region-values-with-branches.md).
- **Another file format.** Extend `BaseFileSource` to read YAML, TOML or `.env` files with the same search directories and environment suffixes; see [BaseFileSource](../03-config-files.md#basefilesource-custom-file-format).

## Pitfalls

- **Resolving the configuration inside `Load()`.** `await DI.resolve(Configuration)` there waits on itself, because the configuration is still resolving. Use the `configuration` argument.
- **An `Order` below `1`.** A source that loads before the file sources loses every scalar and value array the files set. Use `0` only for defaults the files should override.
- **Returning an array to add to a list.** An array from a source replaces the one in the tree. To add entries to a package's list, call `merge()` in a [`configure()` hook](../01-configuration-service.md#configure-hooks).
- **A slow service.** The boot waits for `Load()`. Give the request a timeout, as above.
- **Config-selected services in a source.** `@AutoinjectNamedService` and the other config-selected decorators wait for the configuration too; do not use them in a source.

## See also

- [Custom configuration sources](../04-custom-configuration-sources.md)
- [`@spinajs/configuration-db-source`](../../configuration-db-source/README.md)
- [Keep secrets out of config files](03-keep-secrets-out-of-files.md)
- [Change settings at runtime safely](06-change-settings-at-runtime.md)
