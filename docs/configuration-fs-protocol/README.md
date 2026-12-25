# `@spinajs/configuration-fs-protocol`

Adds the `fs-path://` protocol to [`@spinajs/configuration`](../configuration/README.md). Write `fs-path://<provider>/<path>` in your config, and you read back the absolute path of `<path>` inside that `@spinajs/fs` provider. The root folder stays in one place, the provider entry.

## Install

```sh
npm install @spinajs/configuration-fs-protocol
```

## Features

| Feature | What it does |
| --- | --- |
| [`fs-path://` values](01-fs-path-values.md) | Write a folder relative to a provider; readable once `fsService` has started |
| [Extending the protocol](02-replacing-or-extending-the-protocol.md) | Write a subclass that reports a wrong provider name, or a protocol with its own prefix |
| [Provider path resolution](03-provider-path-resolution.md) | See which path each provider gives, or write a provider with its own folder layout |
| [Recipes](recipes/README.md) | Keep folder paths per environment; write a protocol that creates the folder too |

## Quick start

Point the invoice archive at a folder of the `fs-data` provider. The config file:

```ts sample
const config = {
  fs: {
    defaultProvider: 'fs-data',
    providers: [{ service: 'fsNative', name: 'fs-data', basePath: '/var/lib/billing' }],
  },
  invoices: {
    // resolves to /var/lib/billing/invoices
    archiveDir: 'fs-path://fs-data/invoices',
  },
};

export default config;
```

Import the package once, before `Configuration` is resolved, then read the value:

```ts sample
import '@spinajs/configuration-fs-protocol';
import { Config } from '@spinajs/configuration';
import { AsyncService, Injectable } from '@spinajs/di';

@Injectable()
export class InvoiceArchive extends AsyncService {
  // null until fsService has registered the providers, then the absolute path
  @Config('invoices.archiveDir')
  protected ArchiveDir: string | null;

  public archivePath(): string {
    if (!this.ArchiveDir) {
      throw new Error('invoice archive filesystem is not ready');
    }
    return this.ArchiveDir;
  }
}
```

## Not in this package

It does not read, create or check files or folders: it only computes a path string, on the first read after the file providers exist. It does not work for providers without local paths (`fs-s3`, `fs-ftp`, `fs-onedrive`); their values stay `null`.

## Related packages

- [`@spinajs/configuration`](../configuration/README.md): finds protocol values at load time and dereferences them on read.
- [`@spinajs/configuration-common`](../configuration-common/README.md): `ConfigVarProtocol` and `ConfigVar`, the contract this package implements.
- [`@spinajs/fs`](../fs/README.md): the file providers, `fsService`, `getFs()` and `resolvePath()` the protocol relies on.
- [`@spinajs/configuration-aws-secretmanager-protocol`](../configuration-aws-secretmanager-protocol/README.md): another `ConfigVarProtocol`, for secrets.
