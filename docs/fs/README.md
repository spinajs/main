# `@spinajs/fs`

File storage behind one API: read, write, copy, zip and hash files on a storage you name in the configuration. The package ships local disk, temp files with automatic cleanup and a read-only view. S3, FTP and OneDrive come from packages of their own.

## Install

```sh
npm install @spinajs/fs
```

## Features

### Working with files

| Feature | What it does |
| --- | --- |
| [Providers and configuration](01-providers-and-configuration.md) | Name your storages in the configuration and get one by name or by an `fs://` URI |
| [File operations](02-file-operations.md) | Read, write, copy, move, list and zip files, and see where providers differ |
| [Streams](12-streams.md) | Hash the bytes on their way to a provider, or stop after a set number of them |
| [File hashing](09-file-hashing.md) | Get the digest of a file, a buffer or a stream, or add your own hasher |
| [File metadata](10-file-metadata.md) | Read image, video and document details with `exiftool`; check the real type of a file |
| [CLI commands](11-cli-commands.md) | Inspect and change the files of a configured provider from the terminal |

### Providers

| Feature | What it does |
| --- | --- |
| [Local provider](03-local-provider.md) | Keep files on local disk under one folder; a path that leaves it is refused |
| [Temp file system](04-temp-file-system.md) | Keep temp files on any provider; with `cleanup: true` old ones are deleted |
| [Temp cleanup strategies](05-temp-cleanup-strategies.md) | Delete temp files by age, on an interval or a cron schedule, or by your own rule |
| [Wrapping providers](13-wrapping-providers.md) | Give code a read-only view of a provider, or write your own wrapper around one |
| [Custom providers](06-custom-providers.md) | Write a provider for another storage, such as a database or memory in tests |

### Extending

| Feature | What it does |
| --- | --- |
| [Middlewares](07-middlewares.md) | Write code that runs around file actions: access checks, auditing, metrics |
| [Boot service and provider lookup](08-boot-service-and-provider-lookup.md) | Write your own rules for creating providers at startup and finding them by name |
| [Recipes](recipes/README.md) | Step-by-step guides, from named providers to upload checks, zip exports and signed links |

## Quick start

```ts sample
import { DI } from '@spinajs/di';
import { fs, fsService, getFs } from '@spinajs/fs';

// config: fs.defaultProvider = 'documents', fs.providers = [{ service: 'fsNative', name: 'documents', basePath: './data/documents' }]
export async function saveInvoice(invoiceNumber: string, pdf: Buffer): Promise<string> {
  await DI.resolve(fsService);

  const documents: fs = getFs('documents');
  await documents.mkdir('invoices');
  await documents.write(`invoices/${invoiceNumber}.pdf`, pdf);

  return documents.hash(`invoices/${invoiceNumber}.pdf`);
}
```

Configure the providers first: see [Providers and configuration](01-providers-and-configuration.md).

Every path is normalised before a provider sees it: see [Path normalisation](07-middlewares.md#path-normalisation).

## Not in this package

It does not serve or receive files over HTTP: [`@spinajs/http`](../http/10-responses.md#file-responses) sends a file from a provider and stores [uploads](../http/08-file-uploads.md) in one. It has no provider for remote storage; install one of the packages below.

## Extension points at a glance

| Extension point | DI token and lifetime | Default | Page |
| --- | --- | --- | --- |
| File provider | `fs` (string `'fs'`), `PerInstanceCheck` per `name` | `fsNative`, `fsTemp`, `fsReadOnly` | [Custom providers](06-custom-providers.md), [Local provider](03-local-provider.md#extending-fsnative), [Wrapping providers](13-wrapping-providers.md) |
| File middleware | `FsMiddleware`, resolved as `Array.ofType(FsMiddleware).for(target)` per action | `ReadOnlyFsGuard` | [Middlewares](07-middlewares.md) |
| Temp cleanup strategy | `TempCleanupStrategy`, `NewInstance`, picked by class name | `MaxAgeTempCleanupStrategy` | [Temp cleanup strategies](05-temp-cleanup-strategies.md) |
| File hasher | `FileHasher`, `PerInstanceCheck` per algorithm | `DefaultFileHasher` | [File hashing](09-file-hashing.md) |
| File metadata | `FileInfoService`, singleton | `DefaultFileInfo` | [File metadata](10-file-metadata.md) |
| Boot service | `fsService`, singleton | `fsService` | [Boot service and provider lookup](08-boot-service-and-provider-lookup.md) |
| Provider lookup | `FILE_PROVIDER` (`'__file_provider__'`) factory, registered by `FsBootstrapper` | name lookup in `'__file_provider_instance__'` | [Boot service and provider lookup](08-boot-service-and-provider-lookup.md#provider-lookup-factory) |

## Related packages

- [`@spinajs/fs-s3`](../fs-s3/README.md), [`@spinajs/fs-ftp`](../fs-ftp/README.md), [`@spinajs/fs-onedrive`](../fs-onedrive/README.md): remote providers built on the abstract `fs` class.
- [`@spinajs/authz-fs`](../authz-fs/README.md): ships `AuthzFsMiddleware`, which guards providers with authorization rules.
- [`@spinajs/di`](../di/README.md): resolves the providers, strategies, hashers and middlewares of this package.
- [`@spinajs/configuration`](../configuration/README.md): supplies the `fs.*` keys.
- [`@spinajs/cli`](../cli/README.md): runs the `fs-*` commands.
