# Choose an implementation by name

Register several implementations of one contract, then let a name from an environment variable, a CLI flag or a request pick the one that runs. The name is the class name, or the function name of a factory. Switching implementations becomes a setting, not a code change.

## When to use

- Storage, mail or payment backends that a deployment picks: `'S3Storage'` or `'LocalStorage'`.
- A CLI flag or an API parameter that selects an algorithm or an export format.
- A tenant that uses its own implementation under the same name as the default.

## What you need

- Packages: `@spinajs/di`
- For names stored in configuration files: `@spinajs/configuration`; see [Variations](#variations).

## Steps

1. Register every implementation under the contract. A class is selectable by its class name.
2. When an implementation needs constructor arguments, register a factory and give it a name: an inline arrow function has none.
3. At startup, read the selected name and check it against `getRegisteredNames(Contract)`, so a typo fails with the list of valid names.
4. Resolve with `resolveNamed(Contract, name)`. It always returns a `Promise`.

```ts sample
import { DI, IContainer } from '@spinajs/di';

abstract class FileStorage {
  public abstract url(path: string): string;
}

class LocalStorage extends FileStorage {
  public url(path: string) {
    return `file:///var/data/${path}`;
  }
}

class CdnStorage extends FileStorage {
  constructor(protected readonly host: string) {
    super();
  }

  public url(path: string) {
    return `https://${this.host}/${path}`;
  }
}

DI.register(LocalStorage).as(FileStorage);

// A const arrow function is named after the const; rename it to the class it builds.
const cdnStorage = (container: IContainer) => container.resolve(CdnStorage, [process.env.CDN_HOST ?? 'cdn.example.com']);
Object.defineProperty(cdnStorage, 'name', { value: 'CdnStorage' });
DI.register(cdnStorage).as(FileStorage);

async function selectStorage(name: string) {
  const names = DI.RootContainer.getRegisteredNames(FileStorage);
  if (!names.includes(name)) {
    throw new Error(`STORAGE "${name}" is not registered, use one of: ${names.join(', ')}`);
  }
  return DI.RootContainer.resolveNamed(FileStorage, name);
}

async function main() {
  const storage = await selectStorage(process.env.STORAGE ?? 'CdnStorage');
  console.log(storage.url('avatars/ann.png'));
  // https://cdn.example.com/avatars/ann.png

  await selectStorage('S3Storage').catch((err: Error) => console.log(err.message));
  // STORAGE "S3Storage" is not registered, use one of: LocalStorage, CdnStorage
}

void main();
```

## How it works

1. `getRegisteredNames(Contract)` walks the registrations of the container and all its ancestors (`Array.chainOf(Contract)`, root first) and returns each name once.
2. `resolveNamed(Contract, name)` searches the same lineage from the nearest container up and takes the first registration with that name.
3. A class is resolved through DI in the container that registered it, so its lifetime and injections apply. A factory is called with the resolving container, on every lookup.
4. No registration with that name rejects with `ServiceNotFound`.

See [Named services](../07-named-services.md) for the API and [Child containers](../05-child-containers.md) for the lineage.

## Variations

- **The name lives in a config file.** `@spinajs/configuration` reads it for you, validates it against the registered names, and falls back to a default:

  ```ts
  class Uploads {
    @AutoinjectNamedService('storage.service', FileStorage, { default: 'LocalStorage' })
    protected Storage: FileStorage;
  }
  ```

  See [Config-selected services](../../configuration/08-config-selected-services.md).
- **A tenant overrides one name.** Register a class or a named factory with the same name in the tenant's child container: `resolveNamed` from that child finds it first, the root keeps its own. See [Named services](../07-named-services.md#let-a-tenant-use-a-different-storage-under-the-same-name).
- **Decide in a factory instead.** A factory registered under the contract can read the setting and `container.resolve()` the chosen class, so plain `@Autoinject()` consumers get it; see [Factories](../08-factories.md#choosing-an-implementation-at-resolve-time).

## Pitfalls

- **An inline arrow factory has no name** and never matches: `DI.register(() => new CdnStorage(host)).as(FileStorage)` is not selectable. Assign it to a `const` or set its `name`.
- **Minifiers rename classes.** Names are runtime class names; keep class names in production builds that select by name.
- **`resolveNamed` is always async.** `await` it, also for a sync class.
- **A factory result is not cached.** Every `resolveNamed` of a factory name calls the factory again. Return `container.resolve(SomeClass, [...])` from the factory, as above, so the class's own lifetime applies.

## See also

- [Named services](../07-named-services.md)
- [Factories](../08-factories.md)
- [Build a plugin point with many implementations](02-plugin-point.md)
- [Config-selected services](../../configuration/08-config-selected-services.md)
