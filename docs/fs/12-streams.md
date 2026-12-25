# Streams

Two pass-through `Transform` streams for data on its way to a provider: `DigestStream` hashes every byte it passes on, and `ByteLimitStream` fails once more than a set number of bytes went through. Put them between a source and `writeStream()` with `pipeToClose()`, so you hash and cap a body without reading it twice.

## How it works

1. You build them per stream: `new DigestStream('sha256')`, `new ByteLimitStream(maxBytes)`.
2. They sit in front of the write stream: `pipeToClose([source, limit, digest], await provider.writeStream(key))`.
3. `DigestStream._transform()` updates the hash, counts the bytes and passes the chunk on unchanged. `_flush()` computes the digest when the input ends.
4. `ByteLimitStream._transform()` passes a chunk on while the total stays within `maxBytes`. The chunk that would go over is dropped, and the stream fails with `LimitExceeded`.

## Services and extension points

Plain classes and a function, exported from `@spinajs/fs`; nothing is registered in DI.

| Member | Meaning |
| --- | --- |
| `new DigestStream(algorithm = 'sha256')` | Any algorithm Node's `crypto.createHash` accepts; an unknown one throws when the stream is built. |
| `DigestStream.bytes` | Bytes passed on so far. |
| `DigestStream.digest(encoding = 'hex')` | `'hex'` or `'base64'` of the whole input. Throws `InvalidOperation` before the stream finished. |
| `new ByteLimitStream(maxBytes)` | `maxBytes` must be a non-negative safe integer, else `InvalidArgument`. |
| `ByteLimitStream.bytes` | Bytes passed on so far; never more than `maxBytes`. |
| `pipeToClose(streams, target)` | Pipes the streams in their order into `target`, a stream of `writeStream()`, and resolves on its `'close'`, when the file is stored. Rejects with the first error. `pipeline()` alone resolves on `'finish'`, when an S3 upload can still fail. |

`LimitExceeded` is in `@spinajs/exceptions`. In an `@spinajs/http` route it answers `413`.

## Important behaviour

- **The digest exists only after the input ended.** Read `digest()` after `pipeToClose()` resolved, not on `'data'`.
- **`ByteLimitStream` fails on the first chunk that would cross `maxBytes`**, so an input of exactly `maxBytes` bytes passes and `bytes` never exceeds the limit. It does not check that enough bytes arrived: compare `bytes` with the expected count yourself.
- **The over-limit chunk is dropped whole.** The destination never receives a partial chunk past the limit, but it may hold the bytes before it: remove the partial object after a `LimitExceeded`.
- **`FileHasher.hashStream()` consumes its stream.** Use `DigestStream` when the bytes must also reach a destination.

## Examples

### Store an import file of at most 20 MiB and return its SHA-256

```ts sample
import { LimitExceeded } from '@spinajs/exceptions';
import { ByteLimitStream, DigestStream, getFs, pipeToClose } from '@spinajs/fs';

export async function storeImport(source: NodeJS.ReadableStream, key: string): Promise<{ sha256: string; bytes: number }> {
  const imports = getFs('imports');
  const limit = new ByteLimitStream(20 * 1024 * 1024);
  const digest = new DigestStream('sha256');
  const out = await imports.writeStream(key, { exclusive: true });

  try {
    await pipeToClose([source, limit, digest], out);
  } catch (err) {
    if (err instanceof LimitExceeded) await imports.rm(key);
    throw err;
  }
  return { sha256: digest.digest('hex'), bytes: digest.bytes };
}
```

## Related

- [File operations](02-file-operations.md#write-stream-options): `writeStream()` options and when to wait for `'close'`.
- [File hashing](09-file-hashing.md): `FileHasher` for files already stored.
- [Raw request bodies and digests](../http/24-raw-body-and-digests.md): the same streams under `@RequestStream()`.