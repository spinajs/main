# Custom providers

A provider is a subclass of the abstract `fs` class. Write one to put a new storage backend behind the same API: a cloud bucket, a database blob table, an in-memory store for tests. Code that uses `getFs('name')` does not change.

## How it works

1. You subclass `fs` and decorate it with `@Injectable('fs')` and `@PerInstanceCheck()`. Importing the module registers it.
2. You add a provider entry whose `service` is the class name.
3. `fsService` checks the entry against the class's `@OptionsSchema`, when it has one (see [Provider options](01-providers-and-configuration.md#provider-options)), resolves the class with it as the only constructor argument, and awaits `resolve()` (the class is an `AsyncService`).
4. `fs.__checkInstance__()` compares `Name` with the entry's `name`, so each entry gets one instance.
5. `fsService` publishes the instance under `name`. Callers get the instance itself; the base class runs the registered [middlewares](07-middlewares.md) around every public method.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| File provider | `'fs'` (equal to the `fs` class token), `PerInstanceCheck` per `name` | `fsNative` | `fsTemp`; `fsS3` (`@spinajs/fs-s3`), `fsFTP` (`@spinajs/fs-ftp`), `fsOneDrive` (`@spinajs/fs-onedrive`) | Subclass `fs` (new backend) or `fsNative` (local disk with changes, see [Local provider](03-local-provider.md#extending-fsnative)). Select it with `service`. |

### Contract

The public methods of `fs` ([File operations](02-file-operations.md#instance-api)) are final: they normalise the paths, run the [middlewares](07-middlewares.md) and call a protected `doX` hook with the normalised paths. A subclass implements the hooks (`doDownload`, `doUpload`, `doRead`, `doReadStream`, `doWrite`, `doWriteStream`, `doAppend`, `doExists`, `doDirExists`, `doStat`, `doIsDir`, `doList`, `doMkdir`, `doRm`, `doCopy`, `doMove`, `doRename`, `doZip`, `doUnzip`) plus `Name`, `resolvePath()` and `tmppath()`. A subclass that overrides a public method makes the base constructor throw `InvalidOperation`. Other parts of the package rely on these points:

| Member | Expected by |
| --- | --- |
| `Name` returns `Options.name` | `__checkInstance__`, `ServiceName`, log messages, `IZipResult.fs.Name` |
| constructor takes the provider entry | `fsService`, which passes it as the only argument |
| `doList(path)` returns entry names, `doStat(name)` works on them | [Cleanup strategies](05-temp-cleanup-strategies.md) when your provider is a temp backend |
| `doStat()` fills `CreationTime` or `ModifiedTime` | Age-based cleanup; entries without either are never deleted |
| `doUpload(localPath, dest, options?)` accepts a local path and honours `options.exclusive` | `copy()` and `move()` into your provider reach it through `dstFs.upload` |
| `doMove()` and `doRename()` onto the same path keep the file or throw `IOFail` | callers of `move()` and `rename()`; a copy followed by a delete would lose the file |
| `doWriteStream(path, readStream, options)` honours `options.exclusive`, or throws `MethodNotImplemented` for it | `zip()` into your provider; callers that must never overwrite, such as `@spinajs/upload` |
| `resolvePath(path)` returns a local path | the default `doHash()` and `doMetadata()`; override both when you have no local paths. `unzip()` **into** your provider writes its files at the path this returns, past your hooks; throw `MethodNotImplemented` when there is none |
| `tmppath(ext)` returns a writable local path | `fsTemp.tmppath()` when you are its backend; remote providers download into it |

`doSignedUrl()` is optional; without it `signedUrl()` throws `MethodNotImplemented`. `doHash()`, `doMetadata()`, `doHasEntries()` and `tmpname()` have default implementations. The default `doHasEntries()` lists the directory; override it on a key store whose `list()` stops at the first `/`, so keys nested deeper count too.

`ReadOnly` and `ScopedPaths` tell guards and stores what a provider is; both are `false` unless a subclass overrides them.

### Provider extras: `runAction()`

A method that is not part of the `fs` API but touches files must go through the protected `runAction(action, targets, args, impl, opts?)`, or it skips path normalisation and every middleware.

| Argument | Meaning |
| --- | --- |
| `action` | Name the middlewares see as `ctx.action`. |
| `targets` | One `FsTargetSpec` per path: `path`, `kind` (`FsPathKind`: `'file'` or `'dir'`) and `access` (a list of `FsAccess`), plus optional `fs` (default: this provider) and `role` (default `'source'`). |
| `args` | Every other argument. A middleware may replace entries, so read them back in `impl`. |
| `impl(targets, args)` | Does the work with the normalised `targets[i].path` and the possibly replaced `args`. |
| `opts.stream` | `true` when the result is a write stream: the `after` hooks then wait for its `'close'`. |

```ts sample
import { utimes } from 'node:fs/promises';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsNative, IFsLocalOptions } from '@spinajs/fs';
import { DateTime } from 'luxon';

// config: { service: 'TouchableFs', name: 'documents', basePath: './data/documents' }
@Injectable('fs')
@PerInstanceCheck()
export class TouchableFs extends fsNative<IFsLocalOptions> {
  public touch(path: string, at: DateTime = DateTime.now()): Promise<void> {
    return this.runAction('touch', [{ path, kind: 'file', access: ['write'] }], [at], async ([target], [when]) => {
      const time = (when as DateTime).toJSDate();
      await utimes(this.resolvePath(target.path), time, time);
    });
  }
}
```

Code that gets a provider by name narrows it with `instanceof TouchableFs` before it calls `touch()`.

### A provider on top of another provider

When the files stay on an existing provider and only some actions change (refuse writes, map paths, sweep old files), extend `fsWrapper` instead of `fs`. Every hook already calls the backend named by the entry's `provider` key; override the ones you change. See [Wrapping providers](13-wrapping-providers.md).

### Custom provider: in-memory files for tests

```ts sample
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { IOFail, MethodNotImplemented, ResourceDuplicated } from '@spinajs/exceptions';
import { FileHasher, FileInfoService, fs, fsService, getFs, IFileInfo, IFsUploadOptions, IStat, IWriteStreamOptions, IZipResult } from '@spinajs/fs';
import { DateTime } from 'luxon';
import { finished, PassThrough, Readable } from 'stream';
import { WriteStream } from 'fs';
import { readFile, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

interface IMemoryFsOptions {
  name: string;
}

interface IMemoryEntry {
  data: Buffer;
  created: DateTime;
  modified: DateTime;
}

// config: { service: 'MemoryFs', name: 'test-files' }
@Injectable('fs')
@PerInstanceCheck()
export class MemoryFs extends fs {
  protected Files = new Map<string, IMemoryEntry>();

  // keys an exclusive writeStream has reserved but not stored yet
  protected Writing = new Set<string>();

  constructor(public Options: IMemoryFsOptions) {
    super();
  }

  public get Name(): string {
    return this.Options.name;
  }

  protected entry(path: string): IMemoryEntry {
    const found = this.Files.get(path);
    if (!found) {
      throw new IOFail(`File ${path} not exists in ${this.Name}`);
    }
    return found;
  }

  protected store(path: string, data: Buffer): void {
    const existing = this.Files.get(path);
    const now = DateTime.now();
    this.Files.set(path, { data, created: existing?.created ?? now, modified: now });
  }

  protected async doDownload(path: string): Promise<string> {
    const local = this.tmppath();
    await writeFile(local, this.entry(path).data);
    return local;
  }

  protected async doUpload(srcPath: string, destPath: string, options?: IFsUploadOptions): Promise<void> {
    if (options?.exclusive && this.Files.has(destPath)) {
      throw new ResourceDuplicated(`File ${destPath} already exists in ${this.Name}`);
    }
    this.store(destPath, await readFile(srcPath));
  }

  protected async doHash(path: string, algo?: string): Promise<string> {
    return DI.resolve<FileHasher>(FileHasher, [algo]).hashData(this.entry(path).data);
  }

  protected async doMetadata(path: string): Promise<IFileInfo> {
    return DI.resolve<FileInfoService>(FileInfoService).getInfoFromStream(Readable.from([this.entry(path).data]));
  }

  public resolvePath(path: string): string {
    throw new MethodNotImplemented(`MemoryFs ${this.Name} has no local paths, use download() for ${path}`);
  }

  protected async doRead(path: string, encoding?: BufferEncoding): Promise<string | Buffer> {
    const data = this.entry(path).data;
    return encoding ? data.toString(encoding) : Buffer.from(data);
  }

  protected async doReadStream(path: string, encoding?: BufferEncoding): Promise<NodeJS.ReadableStream> {
    const stream = Readable.from([this.entry(path).data]);
    if (encoding) {
      stream.setEncoding(encoding);
    }
    return stream;
  }

  protected async doWrite(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    this.store(path, typeof data === 'string' ? Buffer.from(data, encoding) : Buffer.from(data));
  }

  protected async doWriteStream(path: string, rStream: NodeJS.ReadableStream | undefined, options: IWriteStreamOptions): Promise<WriteStream | PassThrough> {
    if (options.exclusive) {
      // check and reserve in one synchronous step, so two exclusive writes of one key cannot both pass
      if (this.Files.has(path) || this.Writing.has(path)) {
        throw new ResourceDuplicated(`File ${path} already exists in ${this.Name}`);
      }
      this.Writing.add(path);
    }

    const target = new PassThrough();
    const chunks: Buffer[] = [];

    target.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    target.on('finish', () => this.store(path, Buffer.concat(chunks)));
    if (options.exclusive) target.on('close', () => this.Writing.delete(path));

    if (rStream) {
      // pipe() forwards neither an error of the source nor a source that closes before its end
      finished(rStream, { writable: false }, (err) => {
        if (err) target.destroy(err);
      });
      rStream.pipe(target);
    }

    return target;
  }

  protected async doAppend(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    const current = this.Files.get(path)?.data ?? Buffer.alloc(0);
    const added = typeof data === 'string' ? Buffer.from(data, encoding) : Buffer.from(data);
    this.store(path, Buffer.concat([current, added]));
  }

  protected async doExists(path: string): Promise<boolean> {
    return this.Files.has(path);
  }

  protected async doDirExists(path: string): Promise<boolean> {
    return this.doIsDir(path);
  }

  protected async doIsDir(path: string): Promise<boolean> {
    return path === '' || [...this.Files.keys()].some((k) => k.startsWith(`${path}/`));
  }

  protected async doCopy(path: string, dest: string, dstFs?: fs): Promise<void> {
    if (path === dest && (!dstFs || dstFs === this)) {
      throw new IOFail(`Cannot copy or move ${path} onto itself in ${this.Name}`);
    }
    const data = this.entry(path).data;
    if (dstFs) {
      await dstFs.write(dest, data);
    } else {
      this.store(dest, Buffer.from(data));
    }
  }

  protected async doMove(oldPath: string, newPath: string, dstFs?: fs): Promise<void> {
    await this.doCopy(oldPath, newPath, dstFs);
    await this.doRm(oldPath);
  }

  protected async doRename(oldPath: string, newPath: string): Promise<void> {
    await this.doMove(oldPath, newPath);
  }

  protected async doRm(path: string): Promise<void> {
    for (const k of [...this.Files.keys()]) {
      if (k === path || k.startsWith(`${path}/`)) {
        this.Files.delete(k);
      }
    }
  }

  protected async doMkdir(path: string): Promise<void> {
    // directories exist implicitly through the keys of their files
  }

  protected async doStat(path: string): Promise<IStat> {
    const file = this.Files.get(path);
    if (file) {
      return { IsFile: true, IsDirectory: false, Size: file.data.length, CreationTime: file.created, ModifiedTime: file.modified };
    }
    if (await this.doIsDir(path)) {
      return { IsFile: false, IsDirectory: true };
    }
    throw new IOFail(`Cannot stat ${path} in ${this.Name}`);
  }

  protected async doList(path: string): Promise<string[]> {
    const names = new Set<string>();
    for (const k of this.Files.keys()) {
      const rest = path === '' ? k : k.startsWith(`${path}/`) ? k.slice(path.length + 1) : null;
      if (rest) {
        names.add(rest.split('/')[0]);
      }
    }
    return [...names];
  }

  public tmppath(ext?: string): string {
    return join(tmpdir(), this.tmpname(ext));
  }

  protected async doZip(path: string | (string | string[])[], dstFs: fs, dstFile: string): Promise<IZipResult> {
    throw new MethodNotImplemented(`MemoryFs ${this.Name} does not zip`);
  }

  protected async doUnzip(srcPath: string, destPath: string, dstFs: fs): Promise<string> {
    throw new MethodNotImplemented(`MemoryFs ${this.Name} does not unzip`);
  }
}

export async function seedTestFiles(): Promise<string[]> {
  await DI.resolve(fsService);

  const files = getFs('test-files');
  await files.write('fixtures/users.json', JSON.stringify([{ Id: 1, Login: 'admin' }]), 'utf-8');
  await files.append('fixtures/log.txt', 'seeded\n', 'utf-8');

  return files.list('fixtures');
}
```

## Important behaviour

- The class name is the `service` value. Two provider classes with the same name collide in the registry.
- `fsService` passes only the provider entry to the constructor. Resolve other services with `@Autoinject()`, `@Config()` or `@FileSystem()` properties, as `fsS3` and `fsFTP` do.
- A provider that needs another provider in `resolve()` must name it in its entry's `provider` key; only then does `fsService` create it first.
- `getFs(name)` inside `resolve()` returns the other provider itself.
- Throw `IOFail` for storage failures, to match `fsNative`. Throw `MethodNotImplemented` for operations the backend cannot do.

## Best practices

- Subclass `fsNative` instead of `fs` when files live on local disk: you keep the sandbox, zip and stream handling.
- Override `doHash()` and `doMetadata()` when `resolvePath()` cannot return a local path.
- When the backend cannot zip, unzip or read metadata itself, work on local copies with `withLocalCopies(this, temp, paths, work)`. Only for a provider whose `download()` makes a copy: a local provider returns the file itself, which would be deleted. The function downloads the files, calls `work` with their local paths in the same order and deletes them from `temp`, the provider your `doDownload()` writes to, also when a step fails:

  ```ts
  protected doUnzip(srcPath: string, destPath: string, dstFs: fs): Promise<string> {
    return withLocalCopies(this, this.TempFs, [srcPath], ([local]) => this.TempFs.unzip(local, destPath, dstFs));
  }
  ```
- Make `doUpload()` accept directories if callers will `copy()` directories into your provider from `fsNative`.
- Honour `options.exclusive` in `doUpload()`: throw `ResourceDuplicated` when `dest` exists, atomically if the backend can create-if-absent. Callers such as `@spinajs/configuration-http` rely on it to not overwrite a file.
- Honour `options.exclusive` in `doWriteStream()` the same way, or throw `MethodNotImplemented` when it is set and the backend cannot create a key only if it is absent. Never ignore it: `@spinajs/upload` relies on it. `options` arrives normalised: always an object, and `readStream` is `undefined` when the caller passed none.

## Patterns and antipatterns

```ts
// Don't: Name as a constant breaks one-instance-per-name and every second entry of this service
public Name = 'memory';

// Do: take it from the provider entry
public get Name(): string {
  return this.Options.name;
}
```

## Related

- [File operations](02-file-operations.md): the API every provider implements.
- [Local provider](03-local-provider.md): a full implementation to read.
- [Middlewares](07-middlewares.md): observing every action instead of writing a provider.
