# Stream large files into and out of a bucket

Move video recordings, backups or large CSV exports through S3 without holding them in memory or on local disk. `writeStream()` turns a stream into a multipart upload, `readStream()` hands you the object as a stream, and a stored checksum lets `hash()` answer later without a download.

## When to use

- Files are too large for a `Buffer`: recordings, database dumps, exports of millions of rows.
- You want a SHA-256 next to each object for integrity checks, without reading the object twice.
- A job reads a large partner file line by line, maybe in a legacy encoding.

## What you need

- Packages: `@spinajs/fs`, `@spinajs/fs-s3`
- An S3 provider, here `recordings` and `partner-imports`: see [Connect a bucket, with a local S3 store for development](01-bucket-and-local-s3.md).

## Steps

1. Open a write stream with the object's content type and any metadata you already know. On S3 it is a `PassThrough` whose data `@aws-sdk/lib-storage` uploads: one `PutObject` up to 5 MiB, a multipart upload above.
2. Pipe the source through a `DigestStream` into it, so the checksum is computed on the way.
3. Wait for `'close'` on the write stream. `pipeline()` resolves on `'finish'`, when the last bytes were handed over, not when S3 has the object.
4. Store the checksum as the `hash` metadata entry. Merge it with what is there: `setMetadata()` replaces all user metadata.

```ts sample
import '@spinajs/fs-s3';
import { DigestStream, getFs } from '@spinajs/fs';
import { fsS3 } from '@spinajs/fs-s3';
import { createReadStream } from 'node:fs';
import type { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const stored = (out: Writable) =>
  new Promise<void>((resolve, reject) => {
    out.once('close', () => resolve());
    out.once('error', reject);
  });

export async function uploadRecording(localFile: string, cameraId: string, startedAt: string) {
  const recordings = getFs('recordings') as fsS3;
  const key = `cameras/${cameraId}/${startedAt}.mp4`;

  const digest = new DigestStream('sha256');
  const out = await recordings.writeStream(key, { contentType: 'video/mp4', metadata: { camera: cameraId } });
  const done = stored(out);
  done.catch(() => undefined);

  await pipeline(createReadStream(localFile), digest, out);
  await done;

  const sha256 = digest.digest('hex');
  const current = (await recordings.getMetadata(key)) ?? {};
  await recordings.setMetadata(key, { ...current, hash: sha256 });

  return { key, sha256, bytes: digest.bytes };
}
```

5. Check the object later with `hash(key)`. With a `hash` entry stored, it costs one `HeadObject`, not a download.

```ts sample
import '@spinajs/fs-s3';
import { getFs } from '@spinajs/fs';

export async function recordingIsIntact(key: string, expectedSha256: string): Promise<boolean> {
  return (await getFs('recordings').hash(key)) === expectedSha256;
}
```

6. Read a large object as a stream. With an encoding, `readStream()` decodes the bytes, so a `latin1` export from an old system arrives as proper text.

```ts sample
import '@spinajs/fs-s3';
import { getFs } from '@spinajs/fs';
import { createInterface } from 'node:readline';

export async function importPartnerOrders(key: string, onOrder: (columns: string[]) => Promise<void>): Promise<number> {
  const imports = getFs('partner-imports');
  const input = await imports.readStream(key, 'latin1');

  let count = 0;
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (line.trim() === '') continue;
    await onOrder(line.split(';'));
    count++;
  }

  return count;
}
```

## How it works

```mermaid
sequenceDiagram
  participant App
  participant Digest as DigestStream
  participant Out as PassThrough
  participant Upload as lib-storage Upload
  participant S3
  App->>Digest: pipeline(source, digest, out)
  Digest->>Out: chunks, hashed on the way
  Out->>Upload: body
  Upload->>S3: PutObject, or CreateMultipartUpload and UploadPart
  Upload->>S3: CompleteMultipartUpload
  Out-->>App: close
  App->>S3: HeadObject, CopyObject with the new metadata
```

- `writeStream(key, options)` passes `contentType` as `ContentType`, `metadata` as `Metadata` and `exclusive` as `IfNoneMatch: '*'`. It computes no checksum itself; `write()` and `upload()` do.
- A failed upload emits `'error'` on the write stream, also after `'finish'`, and aborts its multipart upload, so no parts stay behind.
- `setMetadata()` copies the object onto itself with the new metadata and keeps its content headers (`ContentType`, `CacheControl`, ...).
- `hash(key)` returns the stored `hash` entry as it is for SHA-256. For any other algorithm, or without the entry, it streams the whole object.
- `readStream()` returns the `GetObject` body; nothing touches local disk. `read()` holds the whole object in memory, and `download()` writes it to the `fs-temp-s3` filesystem.

See [S3 file provider](../01-s3-file-provider.md#operations), [Object metadata](../03-object-metadata.md) and [Streams](../../fs/12-streams.md).

## Variations

- **Refuse to overwrite.** Pass `exclusive: true`: a second upload of the key fails with `ResourceDuplicated`. Size caps and type checks on the same stream are in [Store an upload with a size cap, a checksum and a type check](../../fs/recipes/02-store-an-upload.md).
- **Let the provider pipe.** `writeStream(key, source, options)` pipes `source` for you and forwards its errors to the write stream. Use it when you need no `DigestStream`.
- **Copy inside the bucket.** `copy(key, newKey)` is a server-side `CopyObject`: no bytes pass through your process.
- **Move to another provider.** `move(key, key, otherFs)` downloads the object into `fs-temp-s3`, uploads it there and deletes the source key. See [Temporary files](../02-temporary-files.md).

## Pitfalls

- **Waiting for `pipeline()` alone.** The object may not be stored yet, and a refused or failed upload is reported only as `'error'` on the write stream.
- **`setMetadata()` without the old entries.** It deletes every key you do not pass, `hash` and `md5` included.
- **Objects over 5 GB.** `setMetadata()` and `copy()` within the bucket use one `CopyObject`, which S3 limits to 5 GB. Keep the checksum of larger objects in your database instead.
- **`read()` on a large object.** It holds the whole object in memory. Use `readStream()`.
- **A stored `hash` is trusted.** `hash()` returns it without reading the content; anyone who may call `setMetadata()` can change it.
- **`stat().Version` is not a checksum.** It is the ETag, and for multipart uploads it is not the content MD5. Compare it only for equality.
- **A byte order mark.** An export that starts with one keeps it as `\uFEFF` in front of the first column, on every provider. Strip it from the first line: `line.replace(/^\uFEFF/, '')`.

## See also

- [Object metadata](../03-object-metadata.md)
- [S3 file provider](../01-s3-file-provider.md)
- [Streams](../../fs/12-streams.md)
- [Store an upload with a size cap, a checksum and a type check](../../fs/recipes/02-store-an-upload.md)
