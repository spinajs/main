# `@spinajs/fs-ftp`

An FTP and FTPS file provider for `@spinajs/fs`. It ships one class, `fsFTP`, which implements the abstract `fs` API on top of the [`basic-ftp`](https://www.npmjs.com/package/basic-ftp) client, so code written against `fs` reads and writes an FTP server without changes.

It does **not** support SFTP (SSH), streaming writes (`writeStream()`), signed URLs, temporary paths (`tmppath()`) or local path resolving (`resolvePath()`); each throws `MethodNotImplemented`. It runs one call at a time over one connection and does **not** reconnect: the connection opens once, when the provider resolves, and a second call started before the first ends closes it.

## Install

```sh
npm install @spinajs/fs-ftp
```

## Features

| Feature | What it does |
| --- | --- |
| [FTP provider](01-ftp-provider.md) | Configure `fsFTP` in `fs.providers`, how it connects at boot, and how code gets it by name |
| [File operations](02-file-operations.md) | What each `fs` method does on FTP: working directory, temp downloads, cross-provider copy and move, zip, unsupported methods |
| [Extending the FTP provider](03-extending-the-ftp-provider.md) | Subclass `fsFTP`, register it under the `fs` token, select it by `service`, override the `doX` and path hooks: reconnect, stream uploads, queue concurrent calls |
| [Middlewares on the FTP provider](04-middlewares-on-the-ftp-provider.md) | How an `FsMiddleware` applies to `fsFTP`: read-only guards, auditing, access control, ordering against `AuthzFsMiddleware` |

## Recipes

Step-by-step guides for connecting over TLS and exchanging files with a partner: [fs-ftp recipes](recipes/README.md).

## Quick start

Configure a provider named `ftp` next to the `fs-temp` provider it downloads into, then write and read a file.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { getFs } from '@spinajs/fs';
import '@spinajs/fs-ftp';

export class AppConfiguration extends FrameworkConfiguration {
  protected onLoad() {
    return {
      fs: {
        defaultProvider: 'local',
        providers: [
          { service: 'fsNative', name: 'local', basePath: '/var/app/files' },
          { service: 'fsNative', name: 'fs-temp', basePath: '/var/app/temp' },
          { service: 'fsFTP', name: 'ftp', host: 'ftp.example.com', port: 21, user: 'app', password: 'secret' },
        ],
      },
    };
  }
}

DI.register(AppConfiguration).as(Configuration);

// after the application bootstrap has resolved fsService
export async function publishGreeting() {
  const ftp = getFs('ftp');
  await ftp.write('outbox/hello.txt', 'hello world');
  return ftp.read('outbox/hello.txt', 'utf-8');
}
```

## Related packages

- [`@spinajs/fs`](../fs/README.md): the abstract `fs` API, `fsService`, `FsMiddleware`, `getFs()`, `@FileSystem()` and the local providers `fsFTP` relies on.
- `@spinajs/fs-s3`, `@spinajs/fs-onedrive`: other remote providers registered under the same `fs` token.
- `@spinajs/di`: the container `fsFTP` is registered in.
- `@spinajs/log`: the `fs` logger `fsFTP` writes connection, command and progress messages to.
