# Keep folder paths in config relative to a file provider

Code that needs a real directory on disk (an archive folder, an import drop folder, a directory a third-party library writes to) usually gets an absolute path from config. With `fs-path://<provider>/<path>` you write the path once, relative to an `@spinajs/fs` provider, and read back the absolute path. Moving the provider's `basePath` moves every folder with it.

## When to use

- Several config keys point at folders under the same root, and the root differs per environment.
- A component needs a plain path string for `node:fs` or another library, not an `fs` provider.
- You want config keys and `getFs('<provider>')` calls to agree on where files live.

## What you need

- Packages: `@spinajs/configuration-fs-protocol`, `@spinajs/configuration`, `@spinajs/fs`
- An `fsNative` provider with a `basePath` in `fs.providers`, see [Providers and configuration](../../fs/01-providers-and-configuration.md)

## Steps

1. Define the providers and write the folder keys as `fs-path://<provider>/<path>`. Inside an array, put each value in an object.

```ts sample
const config = {
  fs: {
    defaultProvider: 'fs-data',
    providers: [
      { service: 'fsNative', name: 'fs-data', basePath: './data' },
      { service: 'fsNative', name: 'fs-logs', basePath: './logs' },
    ],
  },
  invoices: {
    archiveDir: 'fs-path://fs-data/invoices',
    importDir: 'fs-path://fs-data/imports/incoming',
  },
  audit: {
    exportDirs: [{ dir: 'fs-path://fs-logs/audit' }, { dir: 'fs-path://fs-logs/audit-archive' }],
  },
};

export default config;
```

`fsNative` resolves a relative `basePath` against the working directory when the provider starts, so `invoices.archiveDir` reads as `<cwd>/data/invoices`.

2. Import the package once, before anything resolves `Configuration`. The import registers the `fs-path://` protocol.

3. Read the key with `@Config()` in a service, and resolve `fsService` before the first read. Until `fsService` has created the providers, every `fs-path://` value reads as `null`.

```ts sample
import '@spinajs/configuration-fs-protocol';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Config } from '@spinajs/configuration';
import { AsyncService, DI, Injectable } from '@spinajs/di';
import { fsService } from '@spinajs/fs';

@Injectable()
export class InvoiceArchive extends AsyncService {
  @Config('invoices.archiveDir')
  protected ArchiveDir: string | null;

  public async resolve(): Promise<void> {
    await super.resolve();
    await DI.resolve(fsService);

    await mkdir(this.dir(), { recursive: true });
  }

  public async store(month: string, csv: string): Promise<string> {
    const file = join(this.dir(), `invoices-${month}.csv`);
    await writeFile(file, csv, 'utf8');
    return file;
  }

  private dir(): string {
    if (!this.ArchiveDir) {
      throw new Error('invoices.archiveDir does not resolve, check the fs-data entry in fs.providers');
    }
    return this.ArchiveDir;
  }
}
```

4. Read paths inside arrays through the object that holds them.

```ts sample
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';

export async function auditExportDirs(): Promise<string[]> {
  const config = await DI.resolve(Configuration);
  await DI.resolve(fsService);

  return config
    .get<{ dir: string | null }[]>('audit.exportDirs', [])
    .map((entry) => entry.dir)
    .filter((dir): dir is string => !!dir);
}
```

## How it works

```mermaid
sequenceDiagram
  participant Cfg as Configuration
  participant Proto as ConfigurationFsPathProtocol
  participant Fs as fsService
  participant App as InvoiceArchive
  Cfg->>Proto: getVar('fs-data/invoices') while loading
  Proto-->>Cfg: ConfigVar, nothing resolved yet
  App->>Fs: DI.resolve(fsService)
  Fs-->>App: providers registered by name
  App->>Cfg: read invoices.archiveDir
  Cfg->>Proto: run the deferred lookup
  Proto-->>App: getFs('fs-data').resolvePath('invoices')
```

- While the configuration loads, `ConfigurationFsPathProtocol.getVar()` returns a `ConfigVar` that holds the lookup. Nothing is resolved at load time.
- On each read the lookup splits the value at the first `/` into a provider name and a path, calls `getFs(name)` and returns `provider.resolvePath(path)`.
- Any failure logs a warning and returns `null`. The next read tries again. The first string result is cached.

The full flow and every value form are in [`fs-path://` values](../01-fs-path-values.md). How the generic protocol mechanism finds and wraps values is in [Config var protocols](../../configuration/05-config-var-protocols.md).

## Variations

- **The provider root itself.** End the value with `/`: `fs-path://fs-data/` reads as the `basePath` of `fs-data`.
- **A fallback while the providers are not up.** `Configuration.get()` returns the default you pass while the value is still `null`: `config.get('invoices.archiveDir', './data/invoices')`. The same holds for `@Config('invoices.archiveDir', { defaultValue: './data/invoices' })`.
- **The same folder from code.** `getFs('fs-data').resolvePath('invoices')` returns the same string as `fs-path://fs-data/invoices`, for a component that has no config key.
- **A different folder layout for one provider.** Every `fs-path://` value goes through the provider's `resolvePath()`. Override it in a provider subclass, see [Provider path resolution](../03-provider-path-resolution.md).

## Pitfalls

- **Reading too early.** A read in a constructor, or before `fsService` is resolved, gets `null` (or your default). Read at use time, through `@Config()` or `Configuration.get()`, after `DI.resolve(fsService)`.
- **A string placed directly in an array.** `exportDirs: ['fs-path://fs-logs/audit']` reads back as a `ConfigVar` object, not a string. Wrap each entry in an object, as in step 1.
- **Errors never fail the boot.** An unknown provider name, a path that escapes `basePath` (`fs-path://fs-data/../x`) and a provider without local paths (`fsS3`, `fsFTP`, `fsOneDrive`) all read as `null` and log a warning. Check for `null` where you use the path. To get a misspelled provider name logged as an error at boot, see [Create the configured folder on first read](02-create-folder-on-first-read.md#variations).
- **Copying a config object reads every value.** `{ ...config.get('invoices') }` copies the values as they are now, so it copies `null` if `fsService` has not run.
- **The prefix is case-sensitive.** `FS-PATH://...` is not matched and stays a plain string.

## See also

- [`fs-path://` values](../01-fs-path-values.md)
- [Provider path resolution](../03-provider-path-resolution.md)
- [Injecting config values](../../configuration/07-injecting-config-values.md)
- [Local provider](../../fs/03-local-provider.md)
- [Create the configured folder on first read](02-create-folder-on-first-read.md)
