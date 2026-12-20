# `@spinajs/fs-onedrive`

A Microsoft OneDrive / SharePoint file provider for `@spinajs/fs`. `fsOneDrive` authenticates against Microsoft Entra ID with a client secret and builds a Microsoft Graph client at boot.

It reads files: `exists`, `stat`, `list`, `read`, `readStream`, `download`, `hash`, `metadata`, `zip` and `unzip` work on the drive items of the configured drive. The operations that change the drive (`write`, `upload`, `writeStream`, `append`, `mkdir`, `rm`, `copy`, `move`, `rename`) still throw `MethodNotImplemented`; implement the ones you need in a subclass (see [Extending the provider](02-extending-the-provider.md)).

## Install

```sh
npm install @spinajs/fs-onedrive
```

## Features

| Feature | What it does |
| --- | --- |
| [OneDrive provider](01-onedrive-provider.md) | `fsOneDrive`: provider configuration, the boot flow that creates the Graph client, the read operations, and what is not implemented yet |
| [Extending the provider](02-extending-the-provider.md) | Subclass `fsOneDrive` to implement the missing file operations through Graph, change the Graph endpoint or token, and select the subclass from config |

Task-first guides: [Recipes](recipes/README.md).

## Quick start

Configure a OneDrive provider next to the temp provider it needs, then resolve it by name.

```ts sample
import '@spinajs/fs-onedrive';
import { DI } from '@spinajs/di';
import { fsService, getFs } from '@spinajs/fs';

// config/fs.ts
export const config = {
  fs: {
    defaultProvider: 'fs-local',
    providers: [
      { service: 'fsNative', name: 'fs-local', basePath: '/var/app/data' },
      { service: 'fsTemp', name: 'fs-temp', provider: 'fs-local' },
      {
        service: 'fsOneDrive',
        name: 'onedrive',
        provider: 'fs-temp',
        tenantId: process.env.AZURE_TENANT_ID,
        clientId: process.env.AZURE_CLIENT_ID,
        clientSecret: process.env.AZURE_CLIENT_SECRET,
        drive: process.env.ONEDRIVE_DRIVE_ID,
        debug: false,
      },
    ],
  },
};

export async function readContract(name: string): Promise<Buffer> {
  await DI.resolve(fsService);

  return (await getFs('onedrive').read(`contracts/${name}`)) as Buffer;
}
```

## Related packages

- [`@spinajs/fs`](../fs/README.md): the `fs` base class, `fsService` that creates providers from `fs.providers`, `getFs()`, `@FileSystem()` and `FsMiddleware`.
- [`@spinajs/fs-s3`](../fs-s3/README.md): a complete remote provider; read it as a reference when implementing write operations in a subclass.
- `@spinajs/exceptions`: `IOFail`, thrown when a Graph call fails, and `MethodNotImplemented`, thrown by the operations that change the drive.
- `@spinajs/configuration`: loads the provider entries from `fs.providers`.
