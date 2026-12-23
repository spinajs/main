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
| Root reset hook | `protected _restoreRootDir()` | `pwd`, then `cd ..` per segment | | Override to reconnect, log or use `cd /` |
| Directory hook | `protected _setWorkingDir(path)` | `cd /<dirname(path)>` (an absolute dirname as it is), or `cd .` for root files | | Override to prefix a base directory |
| Directory creation hook | `protected _ensureDir(path)` | `Client.ensureDir(dirname(path))`, then `_setWorkingDir(path)` | | Override to skip creation or set permissions |
| Connection | `public resolve()` | `new Client()`, `Client.access()`, progress logging | | Override, call `super.resolve()`, then tune `this.FtpClient` |
| Shutdown | `public dispose()`, called by `DI.dispose()` for cached services | `this.FtpClient.close()` | | Override to add shutdown work, then call `super.dispose()` |
| Unsupported methods | `doWriteStream()`, `tmppath()`, `resolvePath()` | throw `MethodNotImplemented` | | Override with an implementation |
| Action hooks | protected `doDownload`, `doRead`, `doWrite`, `doUpload`, `doStat`, ... | `fsFTP` | | Override the hook; call `super.doX()` to keep the FTP behaviour |

Protected members available to a subclass:

| Member | Type | Meaning |
| --- | --- | --- |
| `Options` | `IFtpConfig` (public) | The provider's checked config entry; [add your own keys](#add-an-option-of-your-own) to it |
| `FtpClient` | `Client` from `basic-ftp` | The connection; created in `resolve()` |
| `TempFs` | `fs` | Getter for the provider named `fs-temp` |
| `Logger` | `Log` | The `fs` logger |
| `FileInfo` | `FileInfoService` | Injected file info service |

## Important behaviour

- `@Injectable('fs')` on `fsFTP` registers **only** `fsFTP`. A subclass without its own `@Injectable('fs')` is never found by `fsService`.
- Selection uses the bare class name. Two classes with the same name under `fs` (in different modules) make the first registered one win; give subclasses unique names.
- `@PerInstanceCheck()` relies on `fs.__checkInstance__()`, which compares `Name` with `creationOptions[0].name`. Keep `Name` returning `Options.name`.
- Not every method calls every hook. `list()`, `mkdir()` and `rename()` (and so same-server `move()`) call `_restoreRootDir()` but not `_setWorkingDir()`; override them too when a directory hook must apply everywhere.
- Your subclass replaces nothing by itself: entries with `service: 'fsFTP'` keep using the stock class.

## Best practices

- Call `super.resolve()` first in an overridden `resolve()`; it creates `FtpClient` and connects.
- Read new config keys from `this.Options`, type them with an interface that extends `IFtpConfig` and declare them with `@OptionsSchema`. A key no schema declares is logged as a warning.
- Keep every call to `FtpClient` sequential: one `basic-ftp` client runs one command at a time.
- Use an [`FsMiddleware`](04-middlewares-on-the-ftp-provider.md) instead of a subclass for cross-cutting checks (guards, auditing) that apply to every provider type. A middleware runs before and after the IO and cannot hold it, so serialising calls needs a subclass.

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

// Do: tune the client fsFTP already opened
public async resolve() {
  await super.resolve();
  this.FtpClient.ftp.socket.setKeepAlive(true, 30000);
}
```

## Examples

### Reconnect after the server drops an idle connection

`basic-ftp` closes the client after a timeout or socket error, and `Client.access()` is the way to reopen it. Every method that talks to the server calls `_restoreRootDir()` first, so the check fits there.

```ts sample
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { getFs } from '@spinajs/fs';
import { fsFTP } from '@spinajs/fs-ftp';

@Injectable('fs')
@PerInstanceCheck()
export class fsFTPResilient extends fsFTP {
  protected async _restoreRootDir() {
    if (this.FtpClient.closed) {
      this.Logger.warn({ provider: this.Name }, 'FTP connection of ${provider} closed, reconnecting');

      await this.FtpClient.access({
        host: this.Options.host,
        port: this.Options.port,
        user: this.Options.user,
        password: this.Options.password,
        secure: this.Options.secure,
      });
    }

    await super._restoreRootDir();
  }
}

// fs.providers entry:
// { service: 'fsFTPResilient', name: 'ftp-partner', host: 'ftp.partner.example', user: 'reports', password: '...' }

export async function publishDailyReport(day: string, csv: string) {
  await getFs('ftp-partner').write(`incoming/${day}.csv`, csv, 'utf-8');
}
```

### Add an option of your own

The subclass inherits the options schema of `fsFTP` and declares only its own keys. An entry with a negative `keepAliveMs` fails the boot, and one without it gets `30000`.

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

  public async resolve() {
    await super.resolve();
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

A stream that fails half way closes the FTP connection, like every broken transfer: combine this with [the reconnect](#reconnect-after-the-server-drops-an-idle-connection).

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

    await this._restoreRootDir();
    await this._ensureDir(path);

    const pass = new PassThrough({ emitClose: false, autoDestroy: false, defaultEncoding: options.encoding });

    this.FtpClient.uploadFrom(pass, basename(path)).then(
      () => pass.emit('close'),
      (err: unknown) => pass.destroy(new IOFail(`Cannot write stream to ${path}`, err)),
    );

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

  // the provider is free for the next call only after 'close'
  await new Promise<void>((resolve, reject) => {
    out.once('close', () => resolve());
    out.once('error', reject);
  });
}
```

### Serialize concurrent calls

`basic-ftp` runs one command at a time and `fsFTP` does not queue. This subclass chains the hooks that talk to the server on one promise queue. A middleware cannot do this: it runs before and after the IO and cannot hold it.

Hooks call each other: `doRm` calls `stat()`, and `doUpload` with `{ exclusive: true }` calls `exists()`, which calls `stat()` (`doExists` itself is not queued). The queue runs a nested call directly when the `AsyncLocalStorage` holds this instance. Without it the inner call would wait for the outer one and never finish. `doReadStream` starts the transfer itself, so the queue can wait until the server confirms it, which is after the stream ended. Consume every stream you open: the next call waits for it.

```ts sample
import { AsyncLocalStorage } from 'async_hooks';
import { basename } from 'path';
import { PassThrough } from 'stream';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { getFs, IFsUploadOptions, IStat } from '@spinajs/fs';
import { fsFTP } from '@spinajs/fs-ftp';

@Injectable('fs')
@PerInstanceCheck()
export class fsFTPQueued extends fsFTP {
  protected Tail: Promise<unknown> = Promise.resolve();
  protected readonly InsideQueue = new AsyncLocalStorage<fsFTPQueued>();

  protected serialized<T>(task: () => Promise<T>, hold?: () => Promise<unknown>): Promise<T> {
    if (this.InsideQueue.getStore() === this) {
      return task();
    }

    const run = this.Tail.then(() => this.InsideQueue.run(this, task));
    this.Tail = run.then(
      () => (hold ? hold().catch(() => undefined) : undefined),
      () => undefined,
    );

    return run;
  }

  protected doDownload(path: string): Promise<string> {
    return this.serialized(() => super.doDownload(path));
  }

  protected doReadStream(path: string, encoding?: BufferEncoding): Promise<NodeJS.ReadableStream> {
    let transfer: Promise<unknown> = Promise.resolve();

    return this.serialized(
      async () => {
        await this._restoreRootDir();
        await this._setWorkingDir(path);

        const pass = new PassThrough({ encoding });
        transfer = this.FtpClient.downloadTo(pass, basename(path));
        transfer.catch((err: Error) => pass.destroy(err));
        return pass;
      },
      () => transfer,
    );
  }

  protected doWrite(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    return this.serialized(() => super.doWrite(path, data, encoding));
  }

  protected doAppend(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    return this.serialized(() => super.doAppend(path, data, encoding));
  }

  protected doUpload(srcPath: string, destPath: string, options?: IFsUploadOptions): Promise<void> {
    return this.serialized(() => super.doUpload(srcPath, destPath, options));
  }

  protected doStat(path: string): Promise<IStat> {
    return this.serialized(() => super.doStat(path));
  }

  protected doList(path: string): Promise<string[]> {
    return this.serialized(() => super.doList(path));
  }

  protected doMkdir(path: string): Promise<void> {
    return this.serialized(() => super.doMkdir(path));
  }

  protected doRename(oldPath: string, newPath: string): Promise<void> {
    return this.serialized(() => super.doRename(oldPath, newPath));
  }

  protected doRm(path: string): Promise<void> {
    return this.serialized(() => super.doRm(path));
  }
}

// fs.providers entry: { service: 'fsFTPQueued', name: 'ftp-partner', host: 'ftp.partner.example', user: 'reports', password: '...' }

export async function publishAll(files: { name: string; body: string }[]) {
  const ftp = getFs('ftp-partner');
  await Promise.all(files.map((f) => ftp.write(`incoming/${f.name}`, f.body, 'utf-8')));
}
```

## Related

- [FTP provider](01-ftp-provider.md): config keys, connection, `fs-temp`.
- [File operations](02-file-operations.md): which methods call the hooks.
- [Middlewares on the FTP provider](04-middlewares-on-the-ftp-provider.md): check or observe every action instead of subclassing.
- [`@spinajs/fs`](../fs/README.md): the abstract `fs` class, for a provider written from scratch.
