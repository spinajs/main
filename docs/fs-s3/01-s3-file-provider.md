# S3 file provider

`fsS3` exposes one S3 bucket as an `fs` provider. Configure it under `fs.providers` with `service: 'fsS3'`, then inject it by name like any other filesystem.

## How it works

1. Importing `@spinajs/fs-s3` runs `@Injectable('fs')` on `fsS3`: the class is registered under the `fs` key and under itself.
2. `fsService.resolve()` (from `@spinajs/fs`) reads `fs.providers`, finds the type registered under `fs` whose class name equals the entry's `service` (`fsS3`), and calls `DI.resolve(fsS3, [entry])`.
3. `@PerInstanceCheck()` makes DI create one `fsS3` per provider `name`: `fs.__checkInstance__()` compares the cached instance's `Name` with `entry.name`.
4. `fsS3.resolve()` creates an `S3Client` from `fs.s3.config` and routes the AWS SDK logger to the `fs` logger. Credentials are masked in the debug log.
5. `fsS3.ensureBucketExists()` sends `HeadBucketCommand`. On `NotFound` or HTTP 404 it sends `CreateBucketCommand` (with `LocationConstraint` set to the client region outside `us-east-1`), unless `createBucketIfNotExists` is `false`, which throws `IOFail`. When another instance creates the bucket at the same moment (`BucketAlreadyOwnedByYou` or `OperationAborted`), it waits up to 60 seconds until the bucket is there and goes on, or throws `IOFail` when it never appears. Any other error (403, network) is logged and rethrown.
6. When the entry has a `signer`, `fsS3.resolve()` resolves it by name. See [Signed URLs](04-signed-urls.md).
7. `fsService` publishes the instance under `__file_provider_instance__`; `@FileSystem('<name>')`, `getFs('<name>')` and `DI.resolve('__file_provider__', ['<name>'])` return it.

A failure in step 4, 5 or 6 rejects `fsService.resolve()`, so the application does not start.

```mermaid
sequenceDiagram
  participant App
  participant fsService
  participant DI
  participant fsS3
  participant S3
  App->>fsService: DI.resolve(fsService)
  fsService->>DI: resolve(fsS3, [providerConfig])
  DI->>fsS3: new fsS3(providerConfig), resolve()
  fsS3->>S3: HeadBucket
  alt bucket missing and createBucketIfNotExists !== false
    fsS3->>S3: CreateBucket
  end
  fsS3->>DI: resolve(signer.service, [signer options])
  fsService-->>App: provider registered as __file_provider_instance__[name]
```

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `fs.s3.config` | `S3ClientConfig` | none, required | any `@aws-sdk/client-s3` client config | Passed to `new S3Client()`. Shared by **every** `fsS3` provider. |
| `fs.providers[].service` | `string` | none | `'fsS3'`, or the class name of an `fsS3` subclass | Selects the provider class. |
| `fs.providers[].name` | `string` | none, required | unique provider name | Name used by `@FileSystem()` and `getFs()`. |
| `fs.providers[].bucket` | `string` | none, required | S3 bucket name, not empty | Bucket every operation targets. Paths are object keys. |
| `fs.providers[].createBucketIfNotExists` | `boolean` | `true` | `true`, `false` | `false` stops `resolve()` from creating a missing bucket. |
| `fs.providers[].conditionalDelete` | `boolean` | `true` | `true`, `false` | `false` makes `move()` and `rename()` delete the source without `If-Match` and without reading its ETag first. See Important behaviour. |
| `fs.providers[].provider` | `string` | none | a provider name | `fsService` creates that provider before this one. `fsS3` itself does not read it. |
| `fs.providers[].signer` | `object` | none | see [Signed URLs](04-signed-urls.md) | Enables `signedUrl()`. |
| `fs.defaultProvider` | `string` | none, required by `fsService` | a provider name | Provider used when none is named. |

The entry options are declared on `fsS3` with [`@OptionsSchema`](../configuration/06-schema-validation.md#options-schemas). The check fills the defaults, reads `'false'` from an environment variable as `false`, refuses a bad entry with `InvalidConfiguration` and warns about an unknown key. Code that builds the provider itself calls it: `new fsS3(checkOptions(fsS3, options))`. Without it neither flag has its default, so a missing bucket is not created and `move()` deletes unconditionally.

The provider also needs `fs-temp-s3`, which the package config ships; see [Temporary files](02-temporary-files.md).

```ts
fs: {
  s3: {
    config: {
      region: 'eu-central-1',
      credentials: { accessKeyId: '...', secretAccessKey: '...' },
      // LocalStack or MinIO:
      // endpoint: 'http://localhost:4566',
      // forcePathStyle: true,
    },
  },
  providers: [
    { service: 'fsS3', name: 'media', bucket: 'acme-media', createBucketIfNotExists: false },
  ],
}
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `fsS3` | `'fs'` and `fsS3`; `PerInstanceCheck`, one instance per provider `name`, created by `fsService` at boot | `fsS3` | other `fs` providers: `fsNative`, `fsTemp`, `@spinajs/fs-ftp`, `@spinajs/fs-onedrive` | Subclass it with `@Injectable('fs')` and `@PerInstanceCheck()` and set `service` to the subclass name. See [Extending the S3 provider](05-custom-s3-provider.md). |
| `FsMiddleware` (from `@spinajs/fs`) | `Array.ofType(FsMiddleware)`, resolved on every top-level action | `ReadOnlyFsGuard` of `@spinajs/fs`, which acts only on a `ReadOnly` provider | `AuthzFsMiddleware` (`@spinajs/authz-fs`), auditing middlewares | Applies to `fsS3` like to any provider; `getFs()` returns the `fsS3` instance itself. See [Middlewares](../fs/07-middlewares.md). |

## Operations

| Method | S3 call | Behaviour |
| --- | --- | --- |
| `write(path, data, encoding?)` | `Upload` (multipart) | Stores `hash` (SHA-256) metadata. A string `data` is stored as bytes in `encoding` (default `utf8`). |
| `writeStream(path, options?)`, `writeStream(path, source, options?)` | `Upload` with a `PassThrough` body: one `PutObject` up to 5 MiB, a multipart upload above | Returns the `PassThrough`. `options.contentType` becomes `ContentType`, `options.metadata` becomes `Metadata` (stored as given; S3 lower-cases the keys; the 2 KB metadata limit applies), `options.exclusive` sends `IfNoneMatch: '*'`. The stream emits `close` once the object is stored, and `error` when the upload fails (`ResourceDuplicated` for a refused exclusive write, else `IOFail`), also after `finish`. A source that fails or closes before its end fails the stream; a destroyed stream stores nothing. Computes no `hash` metadata. See [Write stream options](../fs/02-file-operations.md#write-stream-options). |
| `upload(srcPath, destPath?)` | `Upload` | `srcPath` must be an **absolute** local path. `destPath` defaults to `basename(srcPath)`. Sets `ContentType` to the detected `MimeType`. Stores file info and the hash; see [Object metadata](03-object-metadata.md). |
| `read(path, encoding?)` | `GetObject` | Holds the whole object in memory; use `readStream()` for a large one. |
| `readStream(path, encoding?)` | `GetObject` | Returns the response body. With `encoding`, it emits text; a byte order mark at the start of the object stays in it, as on the other providers. A body that breaks off is an `error` event of the returned stream; destroying the returned stream closes the body. |
| `download(path)` | `GetObject` | Writes to a `fs-temp-s3` temp path with the same extension and returns that local path. The caller deletes it. |
| `append(path, data, encoding?)` | `GetObject` + `Upload` | Downloads, appends locally, uploads the whole file again. |
| `exists(path)` | `HeadObject` | Looks for that exact key: `false` on a `NotFound` error, also for a prefix that only has keys under it (ask `hasEntries()`); any other error is rethrown. |
| `stat(path)` | `HeadObject` | `IsFile: true`, `IsDirectory: false`, `Size` from `ContentLength`, `ModifiedTime` from `LastModified`, `Version` from `ETag`. A missing key throws `IOFail`, the SDK error in `inner`. |
| `copy(path, dest, dstFs?)` | `CopyObject`, or download + `dstFs.upload()` | One key; a prefix is not copied and rejects with `NoSuchKey`. Without `dstFs`, a server-side copy in the same bucket; the key in `CopySource` is URL-encoded per segment. With `dstFs`, a download and an upload. A destination that is the source object is refused with `IOFail` before anything is sent: the same key without `dstFs`, the same bucket and key on another `fsS3`, or the same object behind a wrapper. |
| `move(old, new, dstFs?)`, `rename(old, new)` | `HeadObject`, `copy()`, then `DeleteObject` of the source key with `If-Match` on the ETag read first; with `conditionalDelete: false`, `copy()` and an unconditional `DeleteObject` | Two steps, not atomic. Keys under the source key stay. A destination that is the source object is refused as for `copy`, so the only copy is never deleted. A source written during the copy is not deleted, see Important behaviour. A missing source rejects with the error of the copy, the SDK's `NoSuchKey`. |
| `rm(path)` | `DeleteObject`, then `ListObjectsV2` and `DeleteObjects` | Deletes the key and every key under `path/`, in batches of 1000, as `fsNative` removes a directory with its content. A missing path succeeds. `rm('')` throws `InvalidArgument`: the bucket root is never removed. Any S3 error from the delete or list calls is wrapped in `IOFail` with the original error kept; a batch with failed keys throws `IOFail` naming them. |
| `list(path)` | `ListObjectsV2` with `Delimiter: '/'` | Full keys directly under the prefix `path` (`reports/a.pdf`, where `fsNative` answers `a.pdf`), from every result page; `list('/')` lists the top of the bucket. `doList` adds the trailing `/` to a non-empty `path` itself. |
| `hasEntries(path)` | `ListObjectsV2`, `MaxKeys: 1`, no delimiter | `true` when any key lives under `path/`, nested keys included. |
| `metadata`, `getMetadata`, `setMetadata`, `hash` | `HeadObject`, `CopyObject` | See [Object metadata](03-object-metadata.md). |
| `signedUrl` | signer | See [Signed URLs](04-signed-urls.md). |
| `zip`, `unzip` | `GetObject` | Work on local copies; see [Temporary files](02-temporary-files.md). |
| `mkdir()` | none | No-op. |
| `dirExists()` | none | Always `true`. |
| `isDir()` | none | Always `false`. |
| `tmppath()` | none | Throws `MethodNotImplemented`. Use `fs-temp-s3`. |
| `resolvePath(path)` | none | Returns an absolute path unchanged; throws `MethodNotImplemented` for anything else. |
| `dispose()` | none | Destroys the `S3Client`, so the process can exit. `fs-temp-s3` is a separate provider and is not disposed. |

## Important behaviour

- **One AWS client config for all buckets.** Every `fsS3` provider reads `fs.s3.config`. Buckets in other accounts or regions need a subclass; see [Extending the S3 provider](05-custom-s3-provider.md).
- **A missing bucket is created by default.** Set `createBucketIfNotExists: false` in production, where the bucket and its policies come from infrastructure code.
- **`write` sets no `Content-Type`.** The object is stored as `application/octet-stream`, which browsers then receive from signed URLs. `writeStream()` sets it from `options.contentType`, and `upload()` from the detected `MimeType` when file info found one.
- **`isDir` is always `false` and `dirExists` always `true`.** A middleware's `ctx.isDir(target)` is `false` for every key, so `AuthzFsMiddleware` asks `hasEntries` as well: on `rm` a path with keys under it loses the `fs_acl` rows at it and under it, like a directory ([File ACL](../authz-fs/03-file-acl.md)).
- **`rm` removes a prefix.** `rm('reports')` deletes `reports` and every key under `reports/`. There is no public single-key delete, so do not keep a key and keys under it (`a` next to `a/b`) when you mean to remove only one of them.
- **A move onto itself is refused.** Two provider names can point to one bucket, and `fs.move(uri, uri)` passes the source provider as `dstFs`. A `copy` or `move` whose destination is the source object rejects with `IOFail` and changes nothing. Behind a wrapper (`fsTenant`, `fsReadOnly`, `fsTemp`) the object at the destination is compared by ETag, size and modification time, so a different object with all three equal is refused too.
- **A move keeps a source that changed during the copy.** Without it, a version another writer puts at the source while `move` copies it is deleted with the source, and only the older version survives at the destination. So `move` reads the source ETag with `HeadObject` before the copy, one extra request per move, and deletes the source only if it still has that ETag (`DeleteObject` with `If-Match`, which AWS S3 supports on general purpose buckets). When the source changed meanwhile, S3 answers `412` (or `409` for a write that raced the delete), and `move` rejects with `IOFail`, the S3 error in `inner`: the newer version stays at the source and the destination holds the version that was read. A source someone else removed after the copy counts as moved. A store that refuses the `If-Match` header on `DeleteObject` fails every move with `IOFail` after the destination is written, the source kept and the store's error in `inner`: set `conditionalDelete: false` for it, and `move` deletes the source unconditionally, without the extra request and without this protection.
- **Calls inside an action are unchecked.** `append()` calls `download()`, `copy()` calls `dstFs.upload()` and the `fs-temp-s3` calls run inside the action frame, so middlewares see only the outer call.
- **`list()` is shallow.** Keys under deeper prefixes and the sub-prefixes themselves are not returned.
- **`stat()` has no creation or access time.** `CreationTime` and `AccessTime` are `undefined`.
- **`stat().Version` is the ETag.** For multipart uploads it is not the content MD5; compare it only for equality.
- **Exclusive writes are conditional writes.** `upload(src, dest, { exclusive: true })` and `writeStream(path, { exclusive: true })` send `IfNoneMatch: '*'` after every middleware's check. The 412 that S3 returns for an existing key, or the 409 for a concurrent conditional write that won, becomes `ResourceDuplicated`, and a refused multipart upload is aborted. The guarantee is only as strong as the backend: AWS S3 enforces it, a store without conditional writes overwrites, and LocalStack 3.8.1 lets two concurrent exclusive multipart writes of one key both succeed.
- **AWS requests are logged through the `fs` logger.** Every request writes an `info` entry with the AWS command and its input in its fields, and every failed one an `error` entry, also the `HeadObject` behind an `exists()` that answers `false`. The content of a file is left out; its key and user metadata are not. To keep them out of the production log, route the `fs` logger with a [`final` rule](../log/02-configuration-and-rules.md#additive-rules-and-final) before the catch-all.
- **Errors are AWS SDK errors.** The exception is a missing key in `stat`, `metadata`, `getMetadata` and `hash` for SHA-256: `IOFail` with the path and the bucket, the SDK error in `inner`. Everywhere else the error is the SDK's own: `read`, and `hash` with another algorithm, reject with `NoSuchKey`. A download that breaks off after S3 answered rejects with `IOFail`, the original error in `inner`.

## Best practices

- Keep `fs.s3.config.credentials` out of committed config; load them from the environment, or omit `credentials` to use the AWS default provider chain (instance role, `AWS_PROFILE`).
- Use `forcePathStyle: true` and `endpoint` for LocalStack or MinIO in tests.
- Prefer `readStream()` over `read()` for large objects: `read()` holds the whole object in memory.
- Prefer `writeStream()` with a source stream for large uploads: it streams a multipart upload without a local copy.
- Wait for `close` or `error` of the stream returned by `writeStream()` before reading the object back, not for `finish`; `stream/promises` `pipeline()` resolves on `finish`.
- Call `dispose()` on S3 providers in test teardown, or Mocha keeps running on the open sockets.

## Patterns and antipatterns

```ts
// Don't: 'finish' fires when the PassThrough is drained, before S3 has the object
const out = await media.writeStream('videos/intro.mp4', source);
out.on('finish', () => publish('videos/intro.mp4'));

// Do: 'close' comes once the object is stored; a failed upload (also a refused exclusive write) emits 'error', possibly after 'finish'
const out = await media.writeStream('videos/intro.mp4', source);
out.on('close', () => publish('videos/intro.mp4'));
out.on('error', (err) => logger.error(err));
```

```ts
// Don't: upload() hashes the source through resolvePath(), which rejects relative paths
await media.upload('uploads/photo.jpg');

// Do: pass an absolute local path, for example from the local provider
await media.upload(local.resolvePath('uploads/photo.jpg'), 'photos/photo.jpg');
```

## Examples

### Stream a camera recording into S3

```ts sample
import { Injectable } from '@spinajs/di';
import { FileSystem, fs } from '@spinajs/fs';
import '@spinajs/fs-s3';
import { once } from 'node:events';
import { createReadStream } from 'fs';

@Injectable()
export class RecordingUploader {
  @FileSystem('recordings')
  protected Recordings: fs;

  public async upload(localFile: string, cameraId: string, startedAt: string): Promise<string> {
    const key = `cameras/${cameraId}/${startedAt}.mp4`;
    const out = await this.Recordings.writeStream(key, createReadStream(localFile));

    await once(out, 'close'); // rejects on 'error'

    return key;
  }
}
```

### Move processed reports to another bucket

```ts sample
import { getFs } from '@spinajs/fs';
import '@spinajs/fs-s3';

export async function archiveReports(prefix: string): Promise<number> {
  const inbox = getFs('reports-inbox');
  const archive = getFs('reports-archive');

  const keys = await inbox.list(prefix);
  for (const key of keys) {
    // another provider as dstFs: download from inbox, upload to archive, delete from inbox
    await inbox.move(key, key, archive);
  }

  return keys.length;
}
```

### Check a file before serving it

```ts sample
import { getFs } from '@spinajs/fs';
import '@spinajs/fs-s3';

export async function describeAttachment(key: string) {
  const attachments = getFs('attachments');

  if (!(await attachments.exists(key))) {
    return null;
  }

  const stat = await attachments.stat(key);
  return { key, size: stat.Size, modified: stat.ModifiedTime?.toISO(), etag: stat.Version };
}
```

## Related

- [Temporary files](02-temporary-files.md): the local filesystem behind `read`, `download`, `append`, `zip` and `unzip`.
- [Object metadata](03-object-metadata.md): what `upload` and `write` store next to the object.
- [Signed URLs](04-signed-urls.md): links to objects without exposing the bucket.
- [Extending the S3 provider](05-custom-s3-provider.md): subclassing `fsS3`.
- [`@spinajs/fs`](../fs/README.md): `fsService`, `@FileSystem()`, `getFs()` and the `fs` contract.
