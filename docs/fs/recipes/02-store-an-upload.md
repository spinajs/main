# Store an upload with a size cap, a checksum and a type check

Stream an incoming file straight into a provider, refuse it once it grows past a limit, compute its SHA-256 on the way, and check its real type from the content. The body is never held in memory and never read twice.

## When to use

- Users upload documents or images and you must cap their size.
- You store a checksum next to each file for deduplication or integrity checks.
- The file name and the client's `Content-Type` are not proof of what the file is.
- A file once stored must never be overwritten by a second upload of the same key.

## What you need

- Packages: `@spinajs/fs`, `@spinajs/exceptions`
- A provider for the uploads, eg. `{ service: 'fsNative', name: 'uploads', basePath: './data/uploads' }`. See [Store files by purpose with named providers](01-named-providers.md).

## Steps

1. Open an exclusive write stream: `writeStream(key, { exclusive: true })`. An existing key fails with `ResourceDuplicated` instead of being overwritten.
2. Pipe the body through a `ByteLimitStream` and a `DigestStream` into it. The limit fails the pipeline with `LimitExceeded` on the first chunk past `maxBytes`. The digest hashes every byte it passes on.
3. Wait for `'close'` on the write stream, not only for the pipeline: on S3 the object is stored, and the middlewares' `after` hooks have run, only at `'close'`.
4. Remove the partial file when the pipeline failed, unless the failure was `ResourceDuplicated`: then the file belongs to someone else.
5. Check the stored content with `isOfMimetype()`. It needs a local path, which `download()` gives: the file itself on `fsNative`, a local copy on remote providers.
6. Read the digest only after the stream finished.

```ts sample
import { ResourceDuplicated } from '@spinajs/exceptions';
import { ByteLimitStream, DigestStream, getFs, isOfMimetype } from '@spinajs/fs';
import type { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const MAX_PDF_BYTES = 10 * 1024 * 1024;

const closed = (out: Writable) =>
  new Promise<void>((resolve, reject) => {
    out.once('close', () => resolve());
    out.once('error', reject);
  });

export interface StoredUpload {
  key: string;
  sha256: string;
  bytes: number;
}

export async function storeInvoicePdf(body: NodeJS.ReadableStream, invoiceId: number): Promise<StoredUpload> {
  const uploads = getFs('uploads');
  const key = `invoices/${invoiceId}.pdf`;

  const limit = new ByteLimitStream(MAX_PDF_BYTES);
  const digest = new DigestStream('sha256');
  const out = await uploads.writeStream(key, { exclusive: true, contentType: 'application/pdf' });
  const done = closed(out);
  done.catch(() => undefined);

  try {
    await pipeline(body, limit, digest, out);
    await done;
  } catch (err) {
    if (!(err instanceof ResourceDuplicated)) await uploads.rm(key);
    throw err;
  }

  try {
    await isOfMimetype(await uploads.download(key), 'application/pdf');
  } catch (err) {
    await uploads.rm(key);
    throw err;
  }

  return { key, sha256: digest.digest('hex'), bytes: digest.bytes };
}
```

## How it works

- `ByteLimitStream` counts the bytes it passes on. The chunk that would cross `maxBytes` is dropped whole and the stream fails with `LimitExceeded` (`413` in an `@spinajs/http` route). An input of exactly `maxBytes` passes.
- `DigestStream` updates the hash for each chunk and passes the chunk on unchanged. `digest()` throws `InvalidOperation` before the input ended.
- `writeStream(key, { exclusive: true })` on `fsNative` creates missing parent directories and opens the file with the `wx` flag, so the existence check and the create are one atomic step. An existing file rejects the call itself with `ResourceDuplicated`. `fsS3` sends `IfNoneMatch: '*'` and fails the stream later instead, which is why step 4 checks the error type.
- `isOfMimetype()` detects the type from the content with the `file-type` package and throws `IOFail` on a mismatch or an undetectable type.

See [Streams](../12-streams.md), [Write stream options](../02-file-operations.md#write-stream-options) and [File type checks](../10-file-metadata.md#file-type-checks).

## Variations

- **Take the body from an HTTP route.** `@RequestStream()` in `@spinajs/http` gives a route the raw request stream; pass it as `body`. See [Raw request bodies and digests](../../http/24-raw-body-and-digests.md). For resumable or chunked uploads with their own limits and checks, use `@spinajs/upload`: see its [README](../../upload/README.md).
- **Read size, dimensions or duration.** `uploads.metadata(key)` returns `IFileInfo` (`Width`, `Height`, `Duration`, `MimeType`, ...) through `exiftool`. See [File metadata](../10-file-metadata.md).
- **Hash a file already stored.** `uploads.hash(key)` streams the stored file through `FileHasher`, with `fs.hasher.defaultAlgorithm` (`sha256`) unless you pass an algorithm. See [File hashing](../09-file-hashing.md).
- **Never overwrite, for every caller.** A middleware can force `exclusive` on every `writeStream` of a provider: see [Audit and refuse file actions with a middleware](04-middleware.md#variations).

## Pitfalls

- **Waiting for `pipeline()` alone.** It resolves on the destination's `'finish'`, before an S3 object is stored. Wait for `'close'` too.
- **Reading `digest()` on `'data'`.** The digest exists only after the input ended.
- **Deleting after `ResourceDuplicated`.** That error means the key holds another upload's file. Removing it destroys data you did not write.
- **`fsFTP` rejects every `writeStream()`** with `MethodNotImplemented`. Write the body to a local temp file first and `upload()` it there. `fsOneDrive` does that itself: it stages the body in `fs-temp`.
- **`FileHasher.hashStream()` consumes its stream.** Use `DigestStream` when the same bytes must also reach storage.

## See also

- [Streams](../12-streams.md)
- [File operations](../02-file-operations.md#write-stream-options)
- [File metadata](../10-file-metadata.md)
- [Store files by purpose with named providers](01-named-providers.md)
