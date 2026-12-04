# Create the configured folder on first read

`fs-path://` only computes a path. It does not create the folder. Add a sibling protocol, `fs-dir://`, that reuses the `fs-path://` lookup and creates the folder the first time the value is read. Code that reads the key can write into the folder at once.

## When to use

- Upload, import or export folders must exist before a library writes into them, and you do not want an `mkdir` in every service.
- You want to add behaviour around the `fs-path://` lookup without copying its parsing.

## What you need

- Packages: `@spinajs/configuration-fs-protocol`, `@spinajs/configuration`, `@spinajs/di`, `@spinajs/fs`
- Providers set up as in [Keep folder paths in config relative to a file provider](01-folder-paths-from-providers.md)

## Steps

1. Subclass `ConfigurationFsPathProtocol`, return a new prefix from `Protocol`, and wrap the `ConfigVar` that `super.getVar()` returns. Keep `@Singleton()` and `@Injectable(ConfigVarProtocol)` on the subclass, so the configuration collects it next to `fs-path://`.

```ts sample
import { mkdirSync } from 'node:fs';
import { ConfigVar, ConfigVarProtocol } from '@spinajs/configuration';
import { ConfigurationFsPathProtocol } from '@spinajs/configuration-fs-protocol';
import { Injectable, Singleton } from '@spinajs/di';

@Singleton()
@Injectable(ConfigVarProtocol)
export class FsDirProtocol extends ConfigurationFsPathProtocol {
  get Protocol(): string {
    return 'fs-dir://';
  }

  public async getVar(path: string): Promise<ConfigVar> {
    const location: ConfigVar = await super.getVar(path);

    return new ConfigVar(() => {
      const dir = location.get() as string | null;
      if (dir) {
        mkdirSync(dir, { recursive: true });
      }
      return dir;
    });
  }
}
```

2. Import the module that declares the protocol before anything resolves `Configuration`. In a SpinaJS app, place it in a directory the app loads at start-up.

3. Use the new prefix in config. `fs-path://` keeps working next to it.

```ts sample
const config = {
  fs: {
    defaultProvider: 'fs-data',
    providers: [{ service: 'fsNative', name: 'fs-data', basePath: './data' }],
  },
  uploads: {
    incomingDir: 'fs-dir://fs-data/uploads/incoming',
    rejectedDir: 'fs-dir://fs-data/uploads/rejected',
  },
};

export default config;
```

4. Read the key after `fsService` is resolved. The folder exists when the read returns.

```ts sample
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';

export async function rejectUpload(name: string, reason: string): Promise<string> {
  const config = await DI.resolve(Configuration);
  await DI.resolve(fsService);

  const dir = config.get<string | null>('uploads.rejectedDir');
  if (!dir) {
    throw new Error('uploads.rejectedDir does not resolve, check the fs-data provider');
  }

  const file = join(dir, `${name}.reason.txt`);
  await writeFile(file, reason, 'utf8');
  return file;
}
```

## How it works

- The configuration resolves every class registered under `ConfigVarProtocol` and indexes them by `Protocol`. A different prefix adds a protocol. The default `fs-path://` stays active.
- `super.getVar()` returns the deferred `fs-path://` lookup as a `ConfigVar`. The wrapper calls its `get()`, then creates the folder.
- `ConfigVar` caches the first truthy result, so `mkdirSync` runs once per key. While the providers are not up, `location.get()` is `null`, no folder is created, and the next read tries again.

The protocol contract and the registration rules are in [Replacing or extending the protocol](../02-replacing-or-extending-the-protocol.md).

## Variations

- **Report an unknown provider name at boot.** Replace the default protocol with one that checks the name against `fs.providers`. The second `getVar()` argument is the merged config. A rejected `getVar()` does not stop the boot: it is logged as an error that names the key, and the key keeps the raw `fs-path://...` string.

```ts sample
import { ConfigVar, ConfigVarProtocol } from '@spinajs/configuration';
import { ConfigurationFsPathProtocol } from '@spinajs/configuration-fs-protocol';
import { DI, Injectable, Singleton } from '@spinajs/di';

interface FsProvidersSection {
  fs?: { providers?: { name: string }[] };
}

DI.unregister(ConfigurationFsPathProtocol);

@Singleton()
@Injectable(ConfigVarProtocol)
export class CheckedFsPathProtocol extends ConfigurationFsPathProtocol {
  public async getVar(path: string, configuration?: FsProvidersSection): Promise<ConfigVar> {
    const name = path.substring(0, path.indexOf('/'));
    const known = (configuration?.fs?.providers ?? []).map((p) => p.name);

    if (!known.includes(name)) {
      throw new Error(`fs-path provider '${name}' is not configured, known providers: ${known.join(', ')}`);
    }

    return super.getVar(path);
  }
}
```

`DI.unregister(ConfigurationFsPathProtocol)` removes the default from the `ConfigVarProtocol` list, so only the checked class handles `fs-path://`.

## Pitfalls

- **Resolving inside `getVar()`.** `getVar()` runs while the configuration loads, before `fsService` has created the providers. `getFs()` throws there, and the key keeps the raw string. Always return a `ConfigVar`.
- **Two protocols with the same prefix.** The one registered last wins, which depends on import order. To replace `fs-path://` itself, unregister the default first, as in the variation.
- **Slow work in the wrapper.** `ConfigVar.get()` cannot await and runs on the reading code path until it gets a truthy value. Keep it synchronous and cheap.
- **Remote providers.** `fs-dir://` inherits the `fs-path://` lookup, so a provider without local paths (`fsS3`, `fsFTP`, `fsOneDrive`) reads as `null` and no folder is created.

## See also

- [Replacing or extending the protocol](../02-replacing-or-extending-the-protocol.md)
- [`fs-path://` values](../01-fs-path-values.md)
- [Config var protocols](../../configuration/05-config-var-protocols.md)
- [Keep folder paths in config relative to a file provider](01-folder-paths-from-providers.md)
