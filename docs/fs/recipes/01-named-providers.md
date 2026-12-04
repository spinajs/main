# Store files by purpose with named providers

Give each kind of file its own named provider (`documents`, `avatars`, `exports`) and let code ask for it by that name. Where the files live (local disk, S3, FTP) is then a configuration choice, and moving one kind to another backend changes no code.

## When to use

- Your application stores more than one kind of file and you want them apart, each in its own root.
- Development keeps files on local disk and production on S3 or FTP.
- A service needs a file system without knowing which backend is behind it.

## What you need

- Packages: `@spinajs/fs`, `@spinajs/di`, `@spinajs/configuration`
- Remote backends come from `@spinajs/fs-s3`, `@spinajs/fs-ftp` or `@spinajs/fs-onedrive`.

## Steps

1. List the providers under `fs.providers`. `name` is what code asks for, `service` is the provider class, every other key goes to that class. Set `fs.defaultProvider` too: the boot fails without it.

```ts sample
const config = {
  fs: {
    defaultProvider: 'documents',
    providers: [
      { service: 'fsNative', name: 'documents', basePath: './data/documents' },
      { service: 'fsNative', name: 'avatars', basePath: './data/avatars' },
      { service: 'fsNative', name: 'fs-temp-local', basePath: './data/temp' },
      { service: 'fsTemp', name: 'fs-temp', provider: 'fs-temp-local', cleanup: true },
    ],
  },
};

export default config;
```

2. Resolve `fsService` once during boot. It creates every provider and publishes it under its name. Nothing in the package resolves it for you.
3. In services, take a provider with `@FileSystem('<name>')`. The property reads the provider on every access, so the service may be created before `fsService` resolved.
4. Call the provider's methods with paths relative to its root. The API is the same on every backend.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { FileSystem, fs, fsService } from '@spinajs/fs';

@Injectable()
export class AvatarService {
  @FileSystem('avatars')
  protected Avatars: fs;

  public async save(userId: number, png: Buffer): Promise<string> {
    const path = `${userId}.png`;
    await this.Avatars.write(path, png);
    return path;
  }

  public async load(userId: number): Promise<Buffer | null> {
    const path = `${userId}.png`;
    return (await this.Avatars.exists(path)) ? ((await this.Avatars.read(path)) as Buffer) : null;
  }

  public async remove(userId: number): Promise<void> {
    await this.Avatars.rm(`${userId}.png`);
  }
}

export async function boot(): Promise<AvatarService> {
  await DI.resolve(fsService);
  return DI.resolve(AvatarService);
}
```

5. Outside a class, use `getFs('<name>')`, or `provider()` for the default provider.

```ts sample
import { getFs, provider } from '@spinajs/fs';

export async function storeContract(contractId: number, text: string): Promise<void> {
  const documents = provider();
  await documents.mkdir('contracts');
  await documents.write(`contracts/${contractId}.txt`, text, 'utf-8');
}

export async function readContract(contractId: number): Promise<string> {
  return (await getFs('documents').read(`contracts/${contractId}.txt`, 'utf-8')) as string;
}
```

## How it works

1. `FsBootstrapper` registers the lookup factory that `getFs()` and `@FileSystem()` call.
2. `fsService.resolve()` orders the entries so that a provider named in another entry's `provider` key is created first.
3. For each entry it finds the class registered under `fs` whose class name equals `service`, creates it with the entry, and publishes it under `name`.
4. `getFs(name)` returns that instance. Every call on it normalises the paths against the provider's root and runs the registered [middlewares](../07-middlewares.md).

See [Providers and configuration](../01-providers-and-configuration.md#how-it-works) for the full flow.

## Variations

- **Another backend in production.** Keep the name and change the entry. With `@spinajs/fs-s3` installed and imported, `avatars` moves to a bucket without a code change. The S3 keys, and the temp provider `fsS3` needs for its local copies, are in [S3 file provider](../../fs-s3/01-s3-file-provider.md).

```ts
{ service: 'fsS3', name: 'avatars', bucket: 'app-avatars' }
```

- **Address files by URI.** `new URI('fs://avatars/42.png')` carries the provider and the path. The static `fs.copy()` and `fs.move()` take two URIs, so the source and destination may be different providers.

```ts sample
import { fs, URI } from '@spinajs/fs';

export async function archiveAvatar(userId: number): Promise<void> {
  await fs.move(new URI(`fs://avatars/${userId}.png`), new URI(`fs://documents/archived-avatars/${userId}.png`));
}
```

- **Helper functions.** `read()`, `write()`, `list()`, `copy()` and the rest take an optional provider name and default to `fs.defaultProvider`. See [Helper functions](../02-file-operations.md#helper-functions).
- **An optional provider.** `publishedFs('exports')` returns the provider or `undefined` and never throws.

## Pitfalls

- **`getFs()` in a field initialiser.** It runs when the object is created and throws when `fsService` has not resolved yet. Use `@FileSystem()`.
- **A class field shadows `@FileSystem()`.** With `useDefineForClassFields: true` (the default for target ES2022 and later) the field is defined on the instance as `undefined` and hides the getter.
- **`exists()` helper without a provider** checks a local absolute path with node `access()`, not the default provider. Pass the provider name.
- **No `basePath` on `fsNative`** makes the process working directory the root. Always set it.
- **Bundlers that rename classes** break the `service` lookup: it compares class names.

## See also

- [Providers and configuration](../01-providers-and-configuration.md)
- [File operations](../02-file-operations.md)
- [Local provider](../03-local-provider.md)
- [Build a zip export in a temp file system](03-zip-export-with-temp-files.md)
