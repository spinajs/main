# `@spinajs/fs-onedrive`

A Microsoft OneDrive and SharePoint file provider for [`@spinajs/fs`](../fs/README.md). One provider entry connects one drive, and your code reads, writes, lists, copies, moves and removes its files through the `fs` API, with uploads of any size. It signs in to Microsoft Entra ID with a client secret.

## Install

```sh
npm install @spinajs/fs-onedrive
```

## Features

| Feature | What it does |
| --- | --- |
| [OneDrive provider and file operations](01-onedrive-provider.md) | Connect a drive with an app registration and see what each file method does on it |
| [Extending the provider](02-extending-the-provider.md) | Write a subclass that uses another drive root or Graph cloud, or changes an operation |
| [Recipes](recipes/README.md) | Connect a drive and check it at boot, upload large files and stream them back |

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

export async function archiveContract(name: string, content: Buffer): Promise<Buffer> {
  await DI.resolve(fsService);

  const drive = getFs('onedrive');
  await drive.write(`contracts/${name}`, content);
  return (await drive.read(`contracts/${name}`)) as Buffer;
}
```

## Not in this package

A drive has no local paths, and its links cannot be limited as `signedUrl()` asks. So `tmppath()`, `resolvePath()` and `signedUrl()` throw `MethodNotImplemented`, and `unzip()` onto a OneDrive provider fails too.

## Related packages

- [`@spinajs/fs`](../fs/README.md): the `fs` base class, `fsService` that creates providers from `fs.providers`, `getFs()`, `@FileSystem()` and `FsMiddleware`.
- [`@spinajs/fs-s3`](../fs-s3/README.md): the Amazon S3 provider behind the same `fs` API.
- `@spinajs/exceptions`: `IOFail`, thrown when a Graph call fails, `ResourceDuplicated`, thrown when an exclusive write finds the file, and `MethodNotImplemented`, thrown by the operations OneDrive cannot offer.
- `@spinajs/configuration`: loads the provider entries from `fs.providers`.
