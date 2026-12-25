# File operations

Every provider exposes the same API, defined by the abstract `fs` class. Paths are relative to the provider's root, so code that writes `invoices/42.pdf` works the same on local disk, S3 or FTP.

You reach the API in four ways:

- [methods on a provider](#instance-api): the full API, use it by default;
- [static methods on `fs`](#static-api-on-fs) that take `URI`s: for paths stored as `fs://name/path`;
- [helper functions](#helper-functions) that take a provider name: for a single call on a provider named in a variable;
- [`_`-prefixed wrappers](#functional-wrappers): steps for `_chain()` and `_pipe()` of `@spinajs/util`.

## How it works

1. You get a provider: `getFs('documents')`, `provider()` for the default one, `@FileSystem()` or `new URI('fs://documents/...')`. See [Providers and configuration](01-providers-and-configuration.md#getting-a-provider).
2. You call an instance method, eg. `documents.write('a.txt', 'hello')`.
3. The base `fs` class normalises every path (see [Important behaviour](#important-behaviour)) and runs the registered [middlewares](07-middlewares.md) before the provider touches anything.
4. The provider runs its protected `doX` hook against its backend. `fsNative` resolves the path inside its `basePath` first and wraps failures in `IOFail`. See [Local provider](03-local-provider.md).
5. A call with a destination `fs` writes there through that provider: `fsNative` uses `dstFs.upload(localPath, dest)` for `copy` and `move`, and `dstFs.writeStream()` for `zip`. `unzip` writes to the local path `dstFs.resolvePath(dest)` returns, so its destination needs local paths.

## Instance API

| Method | Returns | Meaning |
| --- | --- | --- |
| `read(path, encoding?)` | `Promise<string \| Buffer>` | Whole file. A `Buffer` without `encoding`. |
| `readStream(path, encoding?)` | `Promise<NodeJS.ReadableStream>` | Read stream. |
| `write(path, data, encoding?)` | `Promise<void>` | Creates or overwrites a file. |
| `writeStream(path, options?)` | `Promise<WriteStream \| PassThrough>` | Write stream to a file. `options` is an `IWriteStreamOptions` object or an encoding; see [Write stream options](#write-stream-options). |
| `writeStream(path, readStream, options?)` | same | Pipes `readStream` into the file. |
| `append(path, data, encoding?)` | `Promise<void>` | Appends to a file; creates it when it is missing. |
| `exists(path)` | `Promise<boolean>` | File or directory exists. For a directory, `fsFTP` and `fsS3` [answer `false`](#where-providers-differ). |
| `dirExists(path)` / `isDir(path)` | `Promise<boolean>` | Path is an existing directory. On `fsS3`, `dirExists()` is always `true` and `isDir()` always `false`: see [Where providers differ](#where-providers-differ). |
| `stat(path)` | `Promise<IStat>` | `IsDirectory`, `IsFile`, `Size`, `CreationTime`, `ModifiedTime`, `AccessTime`, `Version`, `AdditionalData`. Fields a provider cannot supply stay `undefined`. |
| `list(path)` | `Promise<string[]>` | Entry names of a directory (names, not paths; `fsS3` answers [full keys](#where-providers-differ)). |
| `mkdir(path)` | `Promise<void>` | Creates a directory with its parents. |
| `rm(path)` | `Promise<void>` | Deletes a file, or a directory with its content. |
| `copy(path, dest, dstFs?)` | `Promise<void>` | Copies a file or directory, into `dstFs` when given. |
| `move(oldPath, newPath, dstFs?)` | `Promise<void>` | Moves a file or directory. With `dstFs` it uploads there, then deletes the source. |
| `rename(oldPath, newPath)` | `Promise<void>` | Renames within the provider. |
| `upload(srcPath, destPath?, options?)` | `Promise<void>` | Copies a **local** file or directory into the provider. `destPath` defaults to the source base name. With `{ exclusive: true }` (`IFsUploadOptions`, single files only) an existing `destPath` throws `ResourceDuplicated` instead of being overwritten. Middlewares see `options` as `ctx.args[1]` and run before the provider's existence test: [Middlewares](07-middlewares.md#important-behaviour). |
| `download(path)` | `Promise<string>` | Local path to the file. Local providers return the resolved path; remote ones download a copy first. |
| `resolvePath(path)` | `string` | Full local path. |
| `hash(path, algo?)` | `Promise<string>` | Hex digest from [`FileHasher`](09-file-hashing.md). Algorithm defaults to `fs.hasher.defaultAlgorithm` (`sha256`). |
| `metadata(path)` | `Promise<IFileInfo>` | Metadata from [`FileInfoService`](10-file-metadata.md). |
| `zip(paths, dstFs?, dstFile?)` | `Promise<IZipResult>` | Zips files and directories. See [Zip and unzip](#zip-and-unzip). |
| `unzip(srcPath, destPath?, dstFs?)` | `Promise<string>` | Extracts an archive, returns the destination path. |
| `tmpname(ext?)` | `string` | A UUID, with `ext` appended (`ext` includes the dot: `.pdf`). |
| `tmppath(ext?)` | `string` | `tmpname(ext)` inside the provider's root. |
| `signedUrl(path, { until?, disposition? })` | `Promise<string>` | Time-limited public URL. Throws `MethodNotImplemented` on a provider without signed URLs, such as `fsNative`; a wrapper such as `fsTemp` asks its backend. |
| `getSignedUrl(path, until?)` | `Promise<string>` | Alias of `signedUrl(path, { until })`. |
| `hasEntries(path)` | `Promise<boolean>` | Something lives under `path`: a non-empty directory, or on a key store such as S3 any key with that prefix. |
| `BasePath` | `string \| undefined` | The root that absolute paths are made relative to. `undefined` when the provider has none. |
| `ReadOnly` / `ScopedPaths` | `boolean` | What the provider allows: see [Capabilities](13-wrapping-providers.md#capabilities-readonly-and-scopedpaths). |
| `Name` / `ServiceName` | `string` | The provider `name`. |

## Where providers differ

These calls answer differently per storage. Check them before you move code from local disk to a remote provider. They are not the only differences: see the pages of [fsFTP](../fs-ftp/02-file-operations.md), [fsS3](../fs-s3/01-s3-file-provider.md) and [fsOneDrive](../fs-onedrive/01-onedrive-provider.md).

| Call | `fsNative` | `fsFTP` | `fsS3` | `fsOneDrive` |
| --- | --- | --- | --- | --- |
| `exists()` of a folder | `true` | `false` | `false`: only an exact key exists | `true` |
| `dirExists()` | `true` for a folder | `true` for a folder, `false` for the root | always `true` | `true` for a folder |
| `list()` | names of files and folders | names of files and folders | full keys of the objects directly under the path (`reports/a.pdf`), no folders | names of files and folders |
| `rm()` of a missing path | succeeds | rejects with the server's error, usually `550` | succeeds | succeeds |

For a folder, `isDir()` answers like `dirExists()`, except on `fsS3`, where it is always `false`. To ask whether a folder holds something, call `hasEntries()`: it works on all four, except for the root of `fsFTP`, where it is `false`.

## Write stream options

`writeStream()` takes `IWriteStreamOptions` as its last argument. A string there is read as `{ encoding }`.

| Option | Type | `fsNative` | `fsS3` | Meaning |
| --- | --- | --- | --- | --- |
| `encoding` | `BufferEncoding` | encoding of the file stream | default string encoding of the stream | Encoding of string chunks. |
| `exclusive` | `boolean` | creates missing parent directories, then opens with `wx` (atomic) | sends `IfNoneMatch: '*'` | Never overwrite: an existing file fails with `ResourceDuplicated`. |
| `contentType` | `string` | ignored | `ContentType` of the object | Content type for providers that store one. |
| `metadata` | `Record<string, string>` | ignored | user `Metadata` of the object, stored as given | Metadata for providers that store it. |

An exclusive refusal arrives differently per provider:

- `fsNative` rejects the `writeStream()` promise with `ResourceDuplicated`. A source stream you passed is not read: drain or destroy it.
- `fsS3` returns the stream and fails it later with an `'error'` (`ResourceDuplicated`), possibly after `'finish'`.
- `fsOneDrive` stages the body in `fs-temp`, uploads it on end and fails the stream later with an `'error'` (`ResourceDuplicated`), after `'finish'`.
- `fsFTP` rejects every `writeStream()` with `MethodNotImplemented`.

So wait for `'close'` (the data is stored and the middlewares' `after` hooks ran) or `'error'` on the returned stream. Do not wait for `'finish'`, or for `stream/promises` `pipeline()` alone: it resolves on the destination's `'finish'`, before an S3 object or a OneDrive file is stored.

```ts
const out = await files.writeStream('reports/2026-10.csv', source, { exclusive: true, contentType: 'text/csv' });
await new Promise<void>((resolve, reject) => {
  out.once('close', () => resolve());
  out.once('error', reject);
});
```

## Static API on `fs`

Static methods take `URI` objects and call the instance method on `uri.Fs` with `uri.Path`. They exist for every instance method except `metadata`, `hasEntries`, `tmpname`, `signedUrl` and `getSignedUrl`.

| Method | Note |
| --- | --- |
| `fs.copy(src, dest)`, `fs.move(src, dest)` | `dest.Fs` is always passed as `dstFs`, so the URIs may name different providers. Inside one provider `fs.move()` therefore uploads and deletes; `fs.rename()` renames in place. |
| `fs.rename(src, dest)` | `dest` is a `URI` or a plain path. Only its path counts: the file stays on `src.Fs`. |
| `fs.upload(srcPath, destPath)` | `srcPath` is a local path, `destPath` a `URI`. Always pass `destPath`: without it the call throws a `TypeError`. There is no `exclusive` option; use the instance method for that. |
| `fs.zip(path, dstFile)` | `path` is one `URI` or an array; the first one's provider does the zipping. |
| `fs.unzip(srcPath, destPath)` | Extracts into `destPath.Fs`. |
| `fs.tmppath(fsName, ext?)` | Takes a provider name, not a `URI`. |

## Helper functions

Each helper resolves a provider with `provider(fileSystem)` and calls the instance method. `fileSystem` is a provider name, an `fs` instance, or omitted for `fs.defaultProvider`.

| Function | Delegates to |
| --- | --- |
| `read(path, encoding?, fileSystem?)` | `read` |
| `write(path, data, encoding?, fileSystem?)` | `write` |
| `append(path, data, encoding?, fileSystem?)` | `append` |
| `copy(src, dst, srcFs?, dstFs?)` | `copy`, with `dstFs` resolved by name |
| `move(src, dst, srcFs?, dstFs?)` | `move`, with `dstFs` resolved by name |
| `rename(oldPath, newPath, fileSystem?)` | `rename` |
| `rm(path, fileSystem?)` | `rm` |
| `mkdir(path, fileSystem?)` | `mkdir` |
| `list(path, fileSystem?)` | `list` |
| `stat(path, fileSystem?)` | `stat` |
| `dirExists(path, fileSystem?)` / `isDir(path, fileSystem?)` | `dirExists` / `isDir` |
| `download(path, fileSystem?)` | `download` |
| `upload(srcPath, dstPath?, fileSystem?)` | `upload`, without its options |
| `hash(path, algo?, fileSystem?)` | `hash` |
| `exists(path, fileSystem?)` | `exists`; **without** `fileSystem` it checks an absolute local path with node `access()`, not the default provider |
| `zip(srcPath[], dstName, srcFs?, dstFs?)` | `zip`; `srcFs` defaults to `fs-temp`, `dstFs` to `srcFs` |
| `unzip(srcPath, dstName, srcFs?)` | `unzip` into `srcFs`; `srcFs` defaults to `fs-temp` |
| `fileHash(path)` | `FileHasher.hash()` on an absolute local path, default algorithm |
| `fileInfo(path)` | `FileInfoService.getInfo()` on an absolute local path |
| `isOfType(path, extension)` / `isOfMimetype(path, mime)` | Detects the type from the content of a local file; throws `IOFail` on a mismatch or an unknown type. See [File metadata](10-file-metadata.md#file-type-checks). |
| `readFile(path, options?)` | node `readFile` on a local path, as a promise |

### Functional wrappers

Every helper except `provider()` has a `_`-prefixed twin with the same arguments. Use them to compose file steps with the [async combinators](../util/04-async-combinators.md) of `@spinajs/util`; elsewhere call the helper or the provider.

Five return a **function**, a step you pass to `_chain()` as it is:

| Wrapper | Returns |
| --- | --- |
| `_fs(fileSystem)` | `() => fs \| undefined` |
| `_exists(path, fileSystem?)` | `() => Promise<boolean>` |
| `_isOfType(path, extension)` | `() => Promise<void>` |
| `_isOfMimetype(path, mimetype)` | `() => Promise<void>` |
| `_readFile(path, options?)` | `() => Promise<Buffer>` |

The others start the work at once and return the helper's promise, so inside a chain wrap the call in a function:

| Wrapper | Work |
| --- | --- |
| `_read`, `_write`, `_append` | Content of a file on a provider. |
| `_copy`, `_move`, `_rename`, `_rm`, `_mkdir` | Files and directories on a provider; `_copy` and `_move` take a source and a destination provider. |
| `_list`, `_stat`, `_dirExists`, `_isDir` | What is under a path. |
| `_upload`, `_download` | Between the local disk and a provider. |
| `_zip`, `_unzip` | Archives; the source provider defaults to `fs-temp`. |
| `_hash` | Digest of a file on a provider. |
| `_fileHash`, `_fileInfo` | Digest and metadata of an absolute **local** path; no provider involved. |

`@spinajs/util` exports a different `_zip` (it calls functions in parallel): alias one of them when a module needs both.

```ts sample
import { _append, _isOfMimetype, _list, _move } from '@spinajs/fs';
import { _chain } from '@spinajs/util';

export async function acceptScan(localPath: string, name: string): Promise<string[]> {
  return _chain<string[]>(
    _isOfMimetype(localPath, 'application/pdf'),
    () => _move(`incoming/${name}`, `accepted/${name}`, 'scans'),
    () => _append('accepted/log.txt', `${name}\n`, 'utf-8', 'scans'),
    () => _list('accepted', 'scans'),
  );
}
```

## Zip and unzip

- `paths` is a path, or an array of paths and `[sourcePath, entryName]` tuples.
- A plain path to a directory adds its **content** recursively at the root of the archive, without the directory's own name. A plain path to a file is added under its **base name**.
- A tuple adds one file under `entryName` as given (folders included). It is for files only: with a directory as source, the archive gets an empty folder of that name.
- Two sources that end up under one entry name are both stored; an extractor then writes one over the other. Give them different names with tuples.
- Every source must exist. Otherwise `zip()` throws one `IOFail` listing all missing paths.
- `fsNative.zip()` writes to `dstFs`, or to the provider named `fs-temp` when you pass none. `fsTemp.zip()` writes to itself; `fsS3`, `fsFTP` and `fsOneDrive` write to their temp fs.
- `dstFile` defaults to `<uuid>.zip`.
- `IZipResult` gives `fs` (the destination), `asFilePath()`, `asStream(encoding?)`, `asBase64()` and `unlink()`. The first three read the local path, so they need a destination with local paths.
- `unlink()` returns a promise: `await` it.
- `unzip()` extracts into `dstFs` (or the same provider; `fsS3`, `fsFTP` and `fsOneDrive` use their temp fs) at `destPath`, or a new UUID directory, and returns its resolved path. `dstFs` must have local paths: extract to a local provider first when the files belong on a remote one.
- `unzip()` checks every entry of the archive's central directory before it writes the first one. It rejects with `IOFail` naming the entry, and writes nothing, when the archive holds:
  - an entry whose path resolves outside the destination (`../x`, `a/../../x`, `..\x`);
  - an absolute name (`/x`, `C:\x`, `C:x`, `\\server\share\x`);
  - a symbolic link, or any other entry that is not a file or a directory (zip has no hard-link entries);
  - an encrypted entry, or one compressed with a method other than stored or deflate;
  - a name the [path rules](07-middlewares.md#path-normalisation) refuse: a NUL byte, or a segment that holds `:` or ends in `.` or a space.

  Before it writes each entry, it also checks real paths against links already on disk:
  - An entry is refused, naming it, when its own path is a symbolic link or junction.
  - It is also refused when the nearest existing folder above it resolves outside the destination's real path.
  - A link inside the destination that points to another place inside it is followed.
  - The destination may itself be a link: its real path is the root.
  - Not covered: a link that someone creates inside the destination while the unzip runs, between this check and the write. Do not unzip into a folder where others can write during the unzip.

  A write that fails after the check (the destination is a file, an entry lies below an entry that is a file, a broken compressed stream) rejects with `IOFail` naming the destination or the entry. The failing entry's file is removed, but the entries written before it stay extracted.

  There is no limit on the size or ratio of what an archive extracts to, and the CRC of an entry is not verified: check an untrusted archive's size first. Backslashes in entry names are separators on every platform. Names that differ only by case are written to one file on a case-insensitive disk, and the later entry wins. An archive comment of any length and bytes after the archive are allowed. The entries are streamed to disk one at a time; the archive is never held in memory.

```ts
try {
  await uploads.unzip('incoming/archive.zip', 'extracted');
} catch (err) {
  // IOFail: Cannot unzip incoming/archive.zip: entry "../config/app.json" resolves outside the destination
}
```

## Important behaviour

- Every action normalises its paths with `normalizeFsPath` against `fs.BasePath`, with or without middlewares. `..` above the root, a NUL byte and a drive or UNC path outside the base path throw `InvalidArgument`. See [Path normalisation](07-middlewares.md#path-normalisation).
- `fsNative.write()`, `append()`, `rename()` and a non-exclusive `writeStream()` do **not** create missing parent directories: the first three reject with `IOFail`, the stream emits `error`. An exclusive `writeStream()`, `copy()`, `move()` and `upload()` create them.
- `write()` flushes to disk (`fsync`) before it resolves.
- `rm()` does not fail on a missing path, except on `fsFTP`: see [Where providers differ](#where-providers-differ).
- `move()` across devices (`EXDEV`) falls back to copy and delete.
- `copy()` to another provider uploads a local file: `fsNative` passes the source itself, `fsS3`, `fsFTP` and `fsOneDrive` download it to their temp fs first.
- `writeStream(path, readStream)` destroys the write stream when the source stream errors.
- `upload(..., { exclusive: true })` and `writeStream(..., { exclusive: true })` are atomic in `fsNative` (`COPYFILE_EXCL` for single-file uploads, `wx` for streams). In `fsS3` (`IfNoneMatch: '*'`) they are as atomic as the backend's conditional writes: AWS S3 enforces them, LocalStack 3.8.1 does not between concurrent multipart writes. `fsFTP.upload()` checks `exists()` first, so two clients can still race. A third-party provider that ignores `options` overwrites.

## Best practices

- Use `fs-temp` for intermediate files: `tmppath()` gives a unique name, and the cleanup strategy deletes what you forget.
- Pass `encoding` to `read()` when you want text; without it you get a `Buffer`.
- Call `mkdir()` on the parent before `write()` to a new directory.
- Call `unlink()` on an `IZipResult` once you sent the archive.

## Patterns and antipatterns

```ts
// Don't: exists() without a provider checks the process's local disk, not the default provider
const found = await exists('invoices/42.pdf');

// Do: name the provider
const found = await exists('invoices/42.pdf', 'documents');
```

```ts
// Don't: read the whole file into memory to copy it
const data = await source.read('video.mp4');
await target.write('video.mp4', data);

// Do: let the provider copy it
await source.copy('video.mp4', 'video.mp4', target);
```

## Examples

### Export orders as a zip archive

```ts sample
import { getFs } from '@spinajs/fs';

export async function exportOrders(orders: { Id: number; Total: number }[]): Promise<string> {
  const temp = getFs('fs-temp');
  const dir = temp.tmpname();

  await temp.mkdir(dir);
  await temp.write(`${dir}/orders.json`, JSON.stringify(orders), 'utf-8');
  await temp.write(`${dir}/summary.txt`, `${orders.length} orders`, 'utf-8');

  const archive = await temp.zip([dir]);
  const base64 = archive.asBase64();

  await archive.unlink();
  await temp.rm(dir);

  return base64;
}
```

### Stream an upload body into storage

```ts sample
import { getFs } from '@spinajs/fs';
import { Readable } from 'stream';

export async function storeUpload(body: Readable, fileName: string): Promise<number> {
  const uploads = getFs('uploads');
  await uploads.mkdir('incoming');

  const target = await uploads.writeStream(`incoming/${fileName}`, body);
  await new Promise<void>((resolve, reject) => {
    target.on('close', () => resolve());
    target.on('error', reject);
  });

  const info = await uploads.stat(`incoming/${fileName}`);
  return info.Size ?? 0;
}
```

### Use the default provider through helpers

```ts sample
import { list, read, write } from '@spinajs/fs';

export async function appendAuditLine(line: string): Promise<string[]> {
  const current = (await read('audit.log', 'utf-8')) as string;
  await write('audit.log', `${current}${line}\n`, 'utf-8');

  return list('/');
}
```

## Related

- [Providers and configuration](01-providers-and-configuration.md): how providers are created and found.
- [Local provider](03-local-provider.md): path rules and errors of `fsNative`.
- [Temp file system](04-temp-file-system.md): where `fs-temp` keeps its files.
