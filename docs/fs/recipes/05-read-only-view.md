# Give code a read-only view of files

Publish a second provider over the same files that reads them and refuses every change. Code that gets only the read-only name cannot write, delete or overwrite anything there, whatever it calls.

## When to use

- An archive, a folder of contract templates or imported data must stay as it is.
- A report job reads production files and must not be able to change them.
- One part of the application writes a folder and another part only reads it.

## What you need

- Packages: `@spinajs/fs`, `@spinajs/exceptions`

## Steps

1. Configure the files on their own provider, then an `fsReadOnly` entry whose `provider` key names it. `fsService` creates the backend first, whatever the order.

```ts sample
const config = {
  fs: {
    defaultProvider: 'documents',
    providers: [
      { service: 'fsNative', name: 'documents', basePath: './data/documents' },
      { service: 'fsNative', name: 'archive-disk', basePath: './data/archive' },
      { service: 'fsReadOnly', name: 'archive', provider: 'archive-disk' },
    ],
  },
};

export default config;
```

2. Give the reading code the read-only name. Reads, `exists`, `stat`, `list`, `hash`, `metadata`, `download` and `signedUrl` go to the backend.
3. Copy, zip or unzip **out** of it by passing the other provider as the destination.
4. Expect `InvalidOperation` (`fs archive is read-only: <action> refused`) for anything that would change it. The backend is left as it was.

```ts sample
import { InvalidOperation } from '@spinajs/exceptions';
import { FileSystem, fs } from '@spinajs/fs';

export class ContractArchive {
  @FileSystem('archive')
  protected Archive: fs;

  @FileSystem('documents')
  protected Documents: fs;

  public async contractsOf(year: number): Promise<string[]> {
    return (await this.Archive.dirExists(`contracts/${year}`)) ? this.Archive.list(`contracts/${year}`) : [];
  }

  public async restoreToWorkspace(year: number, fileName: string): Promise<void> {
    const path = `contracts/${year}/${fileName}`;
    await this.Archive.copy(path, `restored/${fileName}`, this.Documents);
  }

  public async bundleYear(year: number): Promise<string> {
    await this.Documents.mkdir('bundles');
    const archive = await this.Archive.zip([`contracts/${year}`], this.Documents, `bundles/contracts-${year}.zip`);
    return archive.asFilePath();
  }

  public async tryToChange(path: string): Promise<boolean> {
    try {
      await this.Archive.write(path, 'changed', 'utf-8');
      return true;
    } catch (err) {
      if (err instanceof InvalidOperation) return false;
      throw err;
    }
  }
}
```

## How it works

- `fsReadOnly` is an `fsWrapper`: every hook forwards to the backend, and the ones that change files (`write`, `append`, `writeStream`, `upload`, `mkdir`, `rm`, `rename`, `move`) throw instead. `copy`, `zip` and `unzip` are refused only when the destination is the read-only provider itself.
- Its `ReadOnly` getter answers `true`. The package's `ReadOnlyFsGuard` middleware (order `-900`) refuses, before any IO and before every other middleware, an action with a `write` or `delete` target on any provider whose `ReadOnly` is `true`. That catches what the hooks cannot see: another provider's `zip` or `copy` writing **into** the read-only provider.
- A wrapper answers its backend's `ReadOnly`, so a wrapper on top of `archive` is read-only too.

See [`fsReadOnly`](../13-wrapping-providers.md#fsreadonly) and [`ReadOnlyFsGuard`](../13-wrapping-providers.md#readonlyfsguard).

## Variations

- **Your own provider, read-only by rule.** Any provider whose `ReadOnly` getter returns `true` is guarded by `ReadOnlyFsGuard`. A wrapper can decide it from its own options, and still forward everything else:

```ts sample
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsWrapper, IProviderConfiguration } from '@spinajs/fs';

interface IFrozenOptions extends IProviderConfiguration {
  frozen?: boolean;
}

// config: { service: 'fsFreezable', name: 'catalog', provider: 'catalog-disk', frozen: true }
@Injectable('fs')
@PerInstanceCheck()
export class fsFreezable extends fsWrapper<IFrozenOptions> {
  public override get ReadOnly(): boolean {
    return this.Options.frozen === true || super.ReadOnly;
  }
}
```

Unlike `fsReadOnly`, this one relies on the guard alone: a call made inside another action runs no middleware and is not refused.

- **Read-only for some callers only.** When who may write depends on the user, keep one provider and decide in a middleware, or with `@spinajs/authz-fs`. See [Audit and refuse file actions with a middleware](04-middleware.md).
- **Per-tenant files.** `fsTenant` from `@spinajs/tenancy/fs` is a wrapper of the same kind that maps each tenant's paths under its own prefix. See [Files per tenant](../../tenancy/09-files-per-tenant.md).

## Pitfalls

- **Handing out the backend name.** `getFs('archive-disk')` stays writable. Name only `archive` in code that must not write, and keep `archive-disk` to the jobs that fill it.
- **`move` out of the archive** is refused: a move deletes its source. Use `copy` to another provider.
- **Calls nested inside another action.** No middleware runs for them, so a nested `zip` or `unzip` of another provider into `archive` writes through `resolvePath()` and is not refused. Only top-level calls are.

## See also

- [Wrapping providers](../13-wrapping-providers.md)
- [Middlewares](../07-middlewares.md)
- [Add a behaviour to a provider with a wrapper](06-wrapper-provider.md)
