# `@spinajs/fs-onedrive`

A Microsoft OneDrive / SharePoint file provider for `@spinajs/fs`. `fsOneDrive` authenticates against Microsoft Entra ID with a client secret and builds a Microsoft Graph client at boot.

It implements the file operations of `@spinajs/fs` on one drive: reading, writing, uploads of any size, listing, copying, moving and removing. Three things are not supported, because a drive has no local paths and its links cannot be limited as asked: `tmppath()`, `resolvePath()` (so `unzip()` onto a OneDrive provider fails too) and `signedUrl()`. They throw `MethodNotImplemented`.

## Install

```sh
npm install @spinajs/fs-onedrive
```

## Features

| Feature | What it does |
| --- | --- |
| [OneDrive provider](01-onedrive-provider.md) | `fsOneDrive`: provider configuration, the boot flow that creates the Graph client, what every file operation does on OneDrive, upload sessions, and what is not supported |
| [Extending the provider](02-extending-the-provider.md) | Subclass `fsOneDrive` to change how an operation works, change the Graph endpoint or token, and select the subclass from config |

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

export async function archiveContract(name: string, content: Buffer): Promise<Buffer> {
  await DI.resolve(fsService);

  const drive = getFs('onedrive');
  await drive.write(`contracts/${name}`, content);
  return (await drive.read(`contracts/${name}`)) as Buffer;
}
```

## Related packages

- [`@spinajs/fs-onedrive-user`](../fs-onedrive-user/README.md): the same file operations on the OneDrive of the signed-in user.
- [`@spinajs/fs`](../fs/README.md): the `fs` base class, `fsService` that creates providers from `fs.providers`, `getFs()`, `@FileSystem()` and `FsMiddleware`.
- [`@spinajs/fs-s3`](../fs-s3/README.md): the Amazon S3 provider behind the same `fs` API.
- `@spinajs/exceptions`: `IOFail`, thrown when a Graph call fails, `ResourceDuplicated`, thrown when an exclusive write finds the file, and `MethodNotImplemented`, thrown by the operations OneDrive cannot offer.
- `@spinajs/configuration`: loads the provider entries from `fs.providers`.
