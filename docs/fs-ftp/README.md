# `@spinajs/fs-ftp`

An FTP and FTPS file provider for [`@spinajs/fs`](../fs/README.md), built on the [`basic-ftp`](https://www.npmjs.com/package/basic-ftp) client. Add an `fsFTP` entry to `fs.providers`, and code written against the `fs` API reads and writes files on an FTP server.

## Install

```sh
npm install @spinajs/fs-ftp
```

## Features

| Feature | What it does |
| --- | --- |
| [FTP provider](01-ftp-provider.md) | Configure a server, login and TLS, and get it by name; needs a local `fs-temp` provider |
| [File operations](02-file-operations.md) | See what each `fs` method does on FTP, what it returns and which ones throw |
| [Extending the FTP provider](03-extending-the-ftp-provider.md) | Write a subclass that reconnects, streams uploads or queues concurrent calls |
| [Middlewares on the FTP provider](04-middlewares-on-the-ftp-provider.md) | Write a read-only guard or an audit that runs around file calls, without a subclass |
| [Recipes](recipes/README.md) | Connect over TLS with a check at boot, and exchange files with a partner |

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

## Not in this package

It does not support SFTP (SSH). `writeStream()`, `signedUrl()`, `tmppath()` and `resolvePath()` throw `MethodNotImplemented`, and `zip()` and `unzip()` cannot write onto an FTP provider. It runs one call at a time over one connection and does not reconnect: the connection opens once, when the provider resolves, and a second call started before the first ends closes it.

## Related packages

- [`@spinajs/fs`](../fs/README.md): the abstract `fs` API, `fsService`, `FsMiddleware`, `getFs()`, `@FileSystem()` and the local providers `fsFTP` relies on.
- [`@spinajs/fs-s3`](../fs-s3/README.md), [`@spinajs/fs-onedrive`](../fs-onedrive/README.md): other remote providers registered under the same `fs` token.
- [`@spinajs/di`](../di/README.md): the container `fsFTP` is registered in.
- [`@spinajs/log`](../log/README.md): the `fs` logger `fsFTP` writes connection, command and progress messages to.
