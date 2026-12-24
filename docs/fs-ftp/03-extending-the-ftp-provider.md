# Extending the FTP provider

Subclass `fsFTP` to change how it connects, navigates or transfers files, register the subclass under the `fs` token, and select it per provider with `service`. The stock `fsFTP` stays available for every other entry.

## How it works

1. `fsService` collects every class registered under `fs` with `DI.RootContainer.Registry.getTypes(fs)`.
2. For each `fs.providers` entry it picks the class whose **class name** equals `service`. Your subclass named `fsFTPResilient` is selected by `service: 'fsFTPResilient'`.
3. The entry is checked against the options schema of `fsFTP` and the subclass's own, if it has one. `DI.resolve(subclass, [options])` creates it with the checked copy as `Options` and awaits its `resolve()`. With `@PerInstanceCheck()`, each `name` gets one instance.
4. The instance is published under its `name` as it is, and the [middlewares](04-middlewares-on-the-ftp-provider.md) see it like any other provider.

Override the protected `doX` hooks (`doDownload`, `doWriteStream`, ...), not the public methods: they are final, and the base constructor throws `InvalidOperation` for a subclass that overrides one.

Registration happens when the module with `@Injectable('fs')` is imported. Import it before the application resolves `fsService`, in the same file that imports `@spinajs/fs-ftp` or in your application entry.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| FTP provider class | `fs`, `@PerInstanceCheck()` (one instance per `name`), selected by class name from `service` | `fsFTP` | your subclasses; any other `fs` implementation | `@Injectable('fs')` + `@PerInstanceCheck()` on a subclass, then `service: '<ClassName>'` |
| Connection queue | `protected _atRoot(task)` | Waits for the earlier tasks, opens a closed connection again, calls `_restoreRootDir()`, runs `task` | | Call it around every use of `FtpClient` in your own hooks |
| Root reset hook | `protected _restoreRootDir()` | `pwd`, then `cd ..` per segment | | Override to log or use `cd /` |
| Directory hook | `protected _setWorkingDir(path)` | `cd /<dirname(path)>` (an absolute dirname as it is), or `cd .` for root files | | Override to prefix a base directory |
| Directory creation hook | `protected _ensureDir(path)` | `Client.ensureDir(dirname(path))`, then `_setWorkingDir(path)` | | Override to skip creation or set permissions |
| Client setup | `public resolve()` | `new Client()`, logging, then `_connect()` | | Override and call `super.resolve()` first |
| Connection | `protected _connect()` | `Client.access()`; runs at boot and at every reconnect | | Override, call `super._connect()`, then tune the new socket |
| Shutdown | `public dispose()`, called by `DI.dispose()` for cached services | `this.FtpClient.close()` | | Override to add shutdown work, then call `super.dispose()` |
| Unsupported methods | `doWriteStream()`, `tmppath()`, `resolvePath()` | throw `MethodNotImplemented` | | Override with an implementation |
| Action hooks | protected `doDownload`, `doRead`, `doWrite`, `doUpload`, `doStat`, ... | `fsFTP` | | Override the hook; call `super.doX()` to keep the FTP behaviour |

Protected members available to a subclass:

| Member | Type | Meaning |
| --- | --- | --- |
| `Options` | `IFtpConfig` (public) | The provider's checked config entry; [add your own keys](#add-an-option-of-your-own) to it |
| `FtpClient` | `Client` from `basic-ftp` | The client; created in `resolve()`. Every reconnect gives it a new socket |
| `TempFs` | `fs` | Getter for the provider named `fs-temp` |
| `Logger` | `Log` | The `fs` logger |
| `FileInfo` | `FileInfoService` | Injected file info service |

## Important behaviour

- `@Injectable('fs')` on `fsFTP` registers **only** `fsFTP`. A subclass without its own `@Injectable('fs')` is never found by `fsService`.
- Selection uses the bare class name. Two classes with the same name under `fs` (in different modules) make the first registered one win; give subclasses unique names.
- `@PerInstanceCheck()` relies on `fs.__checkInstance__()`, which compares `Name` with `creationOptions[0].name`. Keep `Name` returning `Options.name`.
- Not every method calls every hook. `list()`, `mkdir()` and `rename()` (and so same-server `move()`) run in `_atRoot()` but do not call `_setWorkingDir()`; override them too when a directory hook must apply everywhere.
- Your subclass replaces nothing by itself: entries with `service: 'fsFTP'` keep using the stock class.

## Best practices

- Call `super.resolve()` first in an overridden `resolve()`; it creates `FtpClient` and connects. Set socket options in `_connect()`, a reconnect opens a new socket.
- Read new config keys from `this.Options`, type them with an interface that extends `IFtpConfig` and declare them with `@OptionsSchema`. A key no schema declares is logged as a warning.
- Use `FtpClient` only inside `_atRoot()`: `basic-ftp` closes the connection when two commands overlap. Do not call a public file method of the same provider inside the task, it would wait for itself.
- Use an [`FsMiddleware`](04-middlewares-on-the-ftp-provider.md) instead of a subclass for cross-cutting checks (guards, auditing) that apply to every provider type.

## Patterns and antipatterns

```ts
// Don't: no @Injectable('fs'); fsService throws "Type fsFTPResilient not registered"
export class fsFTPResilient extends fsFTP {}

// Do
@Injectable('fs')
@PerInstanceCheck()
export class fsFTPResilient extends fsFTP {}
```

```ts
// Don't: a second Client bypasses the hooks and doubles the connections
public async resolve() {
  await super.resolve();
  this.Mirror = new Client();
}

// Do: tune the client of fsFTP, on every connection it opens
protected async _connect() {
  await super._connect();
  this.FtpClient.ftp.socket.setKeepAlive(true, 30000);
}
```

## Examples

### Add an option of your own

The subclass inherits the options schema of `fsFTP` and declares only its own keys. An entry with a negative `keepAliveMs` fails the boot, and one without it gets `30000`. A reconnect opens a new socket, so the option is set in `_connect()`, which also runs then.

```ts sample
import { OptionsSchema } from '@spinajs/configuration';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsFTP, IFtpConfig } from '@spinajs/fs-ftp';

interface KeepAliveOptions extends IFtpConfig {
  keepAliveMs: number;
}

@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({
  type: 'object',
  properties: { keepAliveMs: { type: 'integer', minimum: 0, default: 30000 } },
})
export class fsFTPKeepAlive extends fsFTP {
  constructor(public override Options: KeepAliveOptions) {
    super(Options);
  }

  protected async _connect() {
    await super._connect();
    this.FtpClient.ftp.socket.setKeepAlive(true, this.Options.keepAliveMs);
  }
}

// fs.providers entry: { service: 'fsFTPKeepAlive', name: 'ftp-partner', host: 'ftp.partner.example', user: 'reports', password: '...', keepAliveMs: 10000 }
```

### Run your own work on shutdown

`fsFTP.dispose()` closes the connection. Override it to add your own work and call `super.dispose()`.

```ts sample
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsFTP } from '@spinajs/fs-ftp';

@Injectable('fs')
@PerInstanceCheck()
export class fsFTPClosing extends fsFTP {
  public async dispose(): Promise<void> {
    await super.dispose();
    this.Logger.info({ provider: this.Name }, 'FTP connection of ${provider} closed');
  }
}

// fs.providers entry: { service: 'fsFTPClosing', name: 'ftp', host: 'ftp.example.com', user: 'app', password: '...' }

process.once('SIGTERM', () => {
  void DI.dispose();
});
```

### Add streaming uploads

`fsFTP.doWriteStream()` throws. This subclass returns a `PassThrough` that `basic-ftp` uploads from. It keeps the [write stream contract](../fs/02-file-operations.md#write-stream-options):

- `'close'` comes when the server confirmed the file, not when the stream has taken the last byte. The `after` hooks of middlewares wait for it, so the stream emits `'close'` itself (`emitClose: false`).
- A failed upload emits `'error'`, and so does a source that breaks off: `pipe()` alone would leave the transfer open forever.
- FTP's `STOR` overwrites and has no create-if-absent, so `exclusive: true` is refused with `MethodNotImplemented` instead of being ignored.

The upload holds the connection until it is over, so other calls on the provider wait for the end of the stream.

```ts sample
import { basename } from 'path';
import { finished, PassThrough } from 'stream';
import { createReadStream } from 'fs';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { IOFail, MethodNotImplemented } from '@spinajs/exceptions';
import { getFs } from '@spinajs/fs';
import type { IWriteStreamOptions } from '@spinajs/fs';
import { fsFTP } from '@spinajs/fs-ftp';

@Injectable('fs')
@PerInstanceCheck()
export class fsFTPStreaming extends fsFTP {
  protected async doWriteStream(path: string, source: NodeJS.ReadableStream | undefined, options: IWriteStreamOptions): Promise<PassThrough> {
    if (options.exclusive) {
      throw new MethodNotImplemented('fsFTPStreaming cannot write exclusively');
    }

    const pass = new PassThrough({ emitClose: false, autoDestroy: false, defaultEncoding: options.encoding });

    await new Promise<void>((started, failed) => {
      this._atRoot(async () => {
        await this._ensureDir(path);
        started();

        await this.FtpClient.uploadFrom(pass, basename(path)).then(
          () => pass.emit('close'),
          (err: unknown) => pass.destroy(new IOFail(`Cannot write stream to ${path}`, err)),
        );
      }).catch(failed);
    });

    if (source) {
      finished(source, { writable: false }, (err) => {
        if (err) pass.destroy(err);
      });
      source.pipe(pass);
    }

    return pass;
  }
}

// fs.providers entry: { service: 'fsFTPStreaming', name: 'ftp-backup', host: 'backup.example.com', user: 'backup', password: '...' }

export async function backupDatabaseDump(localDump: string, day: string) {
  const out = await getFs('ftp-backup').writeStream(`dumps/${day}.sql.gz`, createReadStream(localDump));

  // the file is stored only after 'close'
  await new Promise<void>((resolve, reject) => {
    out.once('close', () => resolve());
    out.once('error', reject);
  });
}
```

## Related

- [FTP provider](01-ftp-provider.md): config keys, connection, `fs-temp`.
- [File operations](02-file-operations.md): which methods call the hooks.
- [Middlewares on the FTP provider](04-middlewares-on-the-ftp-provider.md): check or observe every action instead of subclassing.
- [`@spinajs/fs`](../fs/README.md): the abstract `fs` class, for a provider written from scratch.
