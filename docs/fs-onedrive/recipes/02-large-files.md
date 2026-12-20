# Upload large files and stream them back

Move files that do not fit in memory between your app and a OneDrive or SharePoint drive. `upload()` sends a local file in fragments, `writeStream()` takes a body of unknown size, and `readStream()` sends a file to an HTTP response without loading it.

## When to use

- Users upload scans, exports or videos that end up in a SharePoint library or a OneDrive.
- A file is too large to hold in memory as a `Buffer` for `write()`.
- Code that reads files should stream them to an HTTP response instead of loading them whole.

## What you need

- Packages: `@spinajs/fs-onedrive`, `@spinajs/fs`
- An app registration and a provider entry for the drive, as in [Connect a OneDrive or SharePoint drive and check it at boot](01-connect-a-drive.md). Upload sessions need the Graph application permission `Sites.ReadWrite.All`.
- A temp provider named `fs-temp` on local disk, with room for the largest body: `writeStream()` and `download()` write there. See [Build a zip export in a temp file system](../../fs/recipes/03-zip-export-with-temp-files.md) for a temp provider with cleanup.

## Steps

1. Configure the drive. Files up to `simpleUploadLimit` go in one request; larger ones go through an upload session, `uploadFragmentSize` bytes at a time. Both keys are optional.

```ts sample
const config = {
  fs: {
    defaultProvider: 'fs-local',
    providers: [
      { service: 'fsNative', name: 'fs-local', basePath: './data' },
      { service: 'fsNative', name: 'fs-temp-local', basePath: './data/temp' },
      { service: 'fsTemp', name: 'fs-temp', provider: 'fs-temp-local', cleanup: true },
      {
        service: 'fsOneDrive',
        name: 'contracts',
        tenantId: process.env.ONEDRIVE_TENANT_ID,
        clientId: process.env.ONEDRIVE_CLIENT_ID,
        clientSecret: process.env.ONEDRIVE_CLIENT_SECRET,
        drive: process.env.SHAREPOINT_DRIVE_ID,
        debug: false,
        simpleUploadLimit: 4 * 1024 * 1024,
        // A multiple of 320 KiB below 60 MiB; one upload holds this much in memory.
        uploadFragmentSize: 64 * 320 * 1024,
      },
    ],
  },
};

export default config;
```

2. Upload a file that is already on the local disk with `upload()`. `exclusive: true` refuses to replace a file that is already there.

```ts sample
import { ResourceDuplicated } from '@spinajs/exceptions';
import { getFs } from '@spinajs/fs';

export async function storeScan(localPath: string, key: string): Promise<boolean> {
  try {
    await getFs('contracts').upload(localPath, key, { exclusive: true });
    return true;
  } catch (err) {
    if (err instanceof ResourceDuplicated) {
      return false;
    }
    throw err;
  }
}
```

3. Pass a request body to `writeStream()`. The stream is stored when it emits `'close'`; `once()` rejects when it emits `'error'` instead.

```ts sample
import { getFs } from '@spinajs/fs';
import { once } from 'node:events';

export async function storeSignedContract(body: NodeJS.ReadableStream, key: string): Promise<void> {
  const out = await getFs('contracts').writeStream(key, body, { exclusive: true });
  await once(out, 'close');
}
```

4. Read files back as streams, so a large file never sits in memory. `download()` is there for tools that need a local path, such as `isOfMimetype()` from `@spinajs/fs`.

```ts sample
import { getFs, isOfMimetype } from '@spinajs/fs';
import type { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export async function sendContract(key: string, response: Writable): Promise<void> {
  await pipeline(await getFs('contracts').readStream(key), response);
}

export async function checkIsPdf(key: string): Promise<void> {
  const local = await getFs('contracts').download(key);
  try {
    await isOfMimetype(local, 'application/pdf');
  } finally {
    await getFs('fs-temp').rm(local);
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant C as Caller
  participant O as fsOneDrive
  participant T as fs-temp
  participant G as Microsoft Graph
  C->>O: writeStream(key, body, exclusive)
  O->>T: stage the body
  O->>G: POST createUploadSession
  loop every fragment
    O->>G: PUT a byte range to the session URL
  end
  O->>T: remove the staged file
  O-->>C: 'close'
```

- Graph needs the total size of a file before its first byte, so `writeStream()` stages the body in `fs-temp` and uploads it on end. Memory use stays at one fragment.
- The upload session with `exclusive` makes Graph itself refuse an existing file, so two uploads of the same key cannot both succeed.
- A fragment that Graph refuses with 429 or a 5xx status is sent again up to 3 times. Any other failure cancels the session.

The rules for one request, an upload session and retries are in [How upload works](../01-onedrive-provider.md#how-upload-works).

## Variations

- **Small content from memory.** For JSON or CSV built in code, call `write()`; no file is staged.
- **Cap and hash the body.** Put `ByteLimitStream` and `DigestStream` from `@spinajs/fs` between the body and the write stream: see [Store an upload with a size cap, a checksum and a type check](../../fs/recipes/02-store-an-upload.md).
- **A per-user OneDrive.** Override `driveRoot()` to return `/users/{user}/drive`, as in [recipe 01](01-connect-a-drive.md).

## Pitfalls

- **Waiting for `'finish'` or for `pipeline()` alone.** Both come when the body is staged, before it is uploaded. Wait for `'close'`.
- **Aborting with `destroy()`.** `writeStream()` then stores nothing, but a stream destroyed without an error emits neither `'close'` nor `'error'`. Pass an error, `out.destroy(new Error('aborted'))`, when someone waits for the result.
- **No room in `fs-temp`.** `writeStream()` needs local disk space for the whole body, `append()` for the whole file.
- **Passing `contentType` or `metadata`.** OneDrive decides the type of a file itself, so `writeStream()` ignores both.
- **Appending from several processes.** `append()` fails with `IOFail` when the file changed before its upload started; retry it. A change made while the bytes are sent is not noticed, so appends that run at the same time can lose lines without an error. Let one process append, or write one file per process.
- **Leaving downloads behind.** `download()` copies the whole file into `fs-temp`. Remove it when done, and turn on the temp provider's cleanup for the files a crash leaves.

## See also

- [OneDrive provider](../01-onedrive-provider.md)
- [Extending the provider](../02-extending-the-provider.md)
- [Connect a OneDrive or SharePoint drive and check it at boot](01-connect-a-drive.md)
- [Store an upload with a size cap, a checksum and a type check](../../fs/recipes/02-store-an-upload.md)
- [Streams](../../fs/12-streams.md)
