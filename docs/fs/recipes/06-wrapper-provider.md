# Add a behaviour to a provider with a wrapper

Write a provider that keeps its files on another provider and changes only the actions you care about. This recipe builds a recycle bin: `rm()` moves files into a bin folder instead of deleting them, and the bin is hidden from listings. Every other action goes to the backend unchanged.

## When to use

- One provider needs a behaviour the others do not: soft deletes, a size limit, mapped paths, extra checks on write.
- The behaviour belongs to where the files live, not to every provider (that is a [middleware](04-middleware.md)).
- The backend must stay swappable: local disk today, S3 tomorrow.

## What you need

- Packages: `@spinajs/fs`, `@spinajs/di`

## Steps

1. Subclass `fsWrapper`. Its type parameter is the shape of your provider entry, so your own options are typed.
2. Register it with `@Injectable('fs')` and `@PerInstanceCheck()`: one instance per provider `name`.
3. Override the protected `doX` hooks you change. Call the backend through `this.Provider`, or `super.doX(...)` to keep the default forwarding. Never override a public method: the base constructor throws `InvalidOperation` for that.

```ts sample
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsWrapper, IProviderConfiguration } from '@spinajs/fs';

interface IRecycleBinOptions extends IProviderConfiguration {
  binFolder?: string;
}

// config: { service: 'fsRecycleBin', name: 'documents', provider: 'documents-disk', binFolder: '.bin' }
@Injectable('fs')
@PerInstanceCheck()
export class fsRecycleBin extends fsWrapper<IRecycleBinOptions> {
  protected get BinFolder(): string {
    return this.Options.binFolder ?? '.bin';
  }

  protected override async doRm(path: string): Promise<void> {
    const inBin = path === this.BinFolder || path.startsWith(`${this.BinFolder}/`);
    if (path === '' || inBin) {
      return super.doRm(path);
    }

    if (await this.Provider.exists(path)) {
      await this.Provider.move(path, `${this.BinFolder}/${Date.now()}/${path}`);
    }
  }

  protected override async doList(path: string): Promise<string[]> {
    const names = await super.doList(path);
    return path === '' ? names.filter((name) => name !== this.BinFolder) : names;
  }
}
```

4. Import the module before `fsService` resolves, and configure the wrapper on top of the backend.

```ts sample
const config = {
  fs: {
    defaultProvider: 'documents',
    providers: [
      { service: 'fsNative', name: 'documents-disk', basePath: './data/documents' },
      { service: 'fsRecycleBin', name: 'documents', provider: 'documents-disk', binFolder: '.bin' },
    ],
  },
};

export default config;
```

5. Use it like any provider. Deleted files land in the bin; restore one with `move()`, empty the bin with `rm()` on the bin folder.

```ts sample
import { getFs } from '@spinajs/fs';

export async function deleteInvoice(invoiceId: number): Promise<void> {
  await getFs('documents').rm(`invoices/${invoiceId}.pdf`);
}

export async function restore(deletedAt: number, path: string): Promise<void> {
  await getFs('documents').move(`.bin/${deletedAt}/${path}`, path);
}

export async function emptyBin(): Promise<void> {
  await getFs('documents').rm('.bin');
}
```

## How it works

- `fsService` creates `documents-disk` first, because the wrapper's `provider` key names it. `fsWrapper.resolve()` takes it with `getFs()` into `this.Provider` (also public as `Backend`).
- A call such as `getFs('documents').rm('invoices/1.pdf')` normalises the path, runs the middlewares once with the wrapper as the provider and its own path, then calls `doRm()`.
- The backend calls in `doRm()` run inside that action, so no middleware runs a second time for them.
- `BasePath`, `ReadOnly`, `ScopedPaths`, `resolvePath()` and `tmppath()` are the backend's.

See [Wrapping providers](../13-wrapping-providers.md#writing-one).

## Variations

- **A wrapper without changes.** `class fsPassThrough extends fsWrapper {}` with the two decorators publishes a second name for the same files.
- **Limit what a write may hold.** Override `doWrite()` and reject large data with `InvalidArgument`; see the `fsSizeLimited` example in [Writing one](../13-wrapping-providers.md#writing-one).
- **Boot work.** Override `resolve()` and call `super.resolve()` first: the backend is set there. Override `dispose()` for what the wrapper starts itself, as `fsTemp` stops its cleanup strategy.
- **Wrappers on wrappers.** A wrapper's `provider` may name another wrapper; `fsService` orders a chain of any depth. `fsTemp`, `fsReadOnly` and `fsTenant` (from `@spinajs/tenancy/fs`) are all wrappers.
- **A new storage backend.** When files live somewhere no provider reaches, subclass `fs` (or `fsNative` for local disk) and implement every hook. See [Custom providers](../06-custom-providers.md).

## Pitfalls

- **The backend stays published.** `getFs('documents-disk').rm(...)` deletes for real. Give application code the wrapper's name only.
- **`service` is the class name.** Renaming the class, or a bundler that renames it, breaks the config entry.
- **Registering after boot.** `fsService` looks the class up when it resolves. Import the module before.
- **Forgetting `@PerInstanceCheck()`.** Without it two entries of the same class share one instance and one set of options.
- **A behaviour every provider needs** belongs in an `FsMiddleware`, not in a wrapper per provider.

## See also

- [Wrapping providers](../13-wrapping-providers.md)
- [Custom providers](../06-custom-providers.md)
- [Give code a read-only view of files](05-read-only-view.md)
- [Audit and refuse file actions with a middleware](04-middleware.md)
