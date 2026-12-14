# Implement large-file uploads and streamed reads in a OneDrive subclass

`fsOneDrive` ships **no** file operations: `read()`, `write()`, `upload()`, `writeStream()` and every other `fs` method reject with `MethodNotImplemented`. You write them yourself in a subclass that calls Microsoft Graph through the authenticated `Client` the base class builds. This recipe implements `exists()`, `upload()` for files of any size, `readStream()` and `download()`.

It leaves out `writeStream()`: Graph has no writable stream, only a single `PUT` or chunks through an upload session. Code written for `fsNative` or `fsS3` that pipes a body into `writeStream()` stages the stream in `fs-temp` instead and hands the file to `upload()`.

## When to use

- Users upload scans, exports or videos that end up in a SharePoint library or a OneDrive.
- A file is too large to hold in memory as a `Buffer` for `write()`.
- Code that reads files should stream them to an HTTP response instead of loading them whole.

## What you need

- Packages: `@spinajs/fs-onedrive`, `@spinajs/fs`, `@spinajs/di`, `@spinajs/exceptions`, `@microsoft/microsoft-graph-client` (a dependency of `@spinajs/fs-onedrive`)
- An app registration and a provider entry for the drive, as in [Connect a OneDrive or SharePoint drive and check it at boot](01-connect-a-drive.md), with `service: 'fsOneDriveTransfer'`.
- A temp provider named `fs-temp` on local disk. `download()` writes into it, and callers stage uploads there. See [Build a zip export in a temp file system](../../fs/recipes/03-zip-export-with-temp-files.md) for a temp provider with cleanup.

## Steps

1. Subclass `fsOneDrive` and implement the hooks behind `exists()`, `upload()`, `readStream()` and `download()`. Every other operation keeps rejecting with `MethodNotImplemented`.

```ts sample
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { ResourceDuplicated } from '@spinajs/exceptions';
import { IFsUploadOptions } from '@spinajs/fs';
import { fsOneDrive } from '@spinajs/fs-onedrive';
import { GraphError, LargeFileUploadTask, ResponseType, StreamUpload } from '@microsoft/microsoft-graph-client';

// Graph limits the size of a single PUT; larger files go through an upload session.
const SINGLE_PUT_LIMIT = 4 * 1024 * 1024;

@Injectable('fs')
@PerInstanceCheck()
export class fsOneDriveTransfer extends fsOneDrive {
  protected item(path: string): string {
    const clean = path.replace(/^\/+|\/+$/g, '');
    const root = `/drives/${this.Options.drive}/root`;
    return clean ? `${root}:/${clean.split('/').map(encodeURIComponent).join('/')}:` : root;
  }

  protected async doExists(path: string): Promise<boolean> {
    try {
      await this.Client.api(this.item(path)).select('id').get();
      return true;
    } catch (err) {
      if (err instanceof GraphError && err.statusCode === 404) {
        return false;
      }
      throw err;
    }
  }

  protected async doUpload(srcPath: string, destPath: string, options?: IFsUploadOptions): Promise<void> {
    if (options?.exclusive && (await this.doExists(destPath))) {
      throw new ResourceDuplicated(`${destPath} already exists in ${this.Name}`);
    }

    const { size } = await stat(srcPath);
    if (size <= SINGLE_PUT_LIMIT) {
      await this.Client.api(`${this.item(destPath)}/content`).put(await readFile(srcPath));
      return;
    }

    const session = await LargeFileUploadTask.createUploadSession(this.Client, `${this.item(destPath)}/createUploadSession`, {
      item: { '@microsoft.graph.conflictBehavior': options?.exclusive ? 'fail' : 'replace' },
    });
    const file = new StreamUpload(createReadStream(srcPath), basename(destPath), size);
    await new LargeFileUploadTask(this.Client, file, session).upload();
  }

  protected async doReadStream(path: string, encoding?: BufferEncoding): Promise<NodeJS.ReadableStream> {
    // The Graph client calls the global fetch, so the body is a web stream, not a Node stream.
    const body: ReadableStream<Uint8Array> = await this.Client.api(`${this.item(path)}/content`).responseType(ResponseType.STREAM).get();
    const stream = Readable.fromWeb(body);
    return encoding ? stream.setEncoding(encoding) : stream;
  }

  protected async doDownload(path: string): Promise<string> {
    const local = this.tmpname(extname(path));
    await pipeline(await this.doReadStream(path), await this.TempFs.writeStream(local));
    return this.TempFs.resolvePath(local);
  }
}
```

2. On the caller side, replace `writeStream()` with two steps: stream the body into a file in `fs-temp`, then `upload()` that file. The upload's errors, `ResourceDuplicated` included, reach the caller, and the staged file is removed either way.

```ts sample
import { getFs } from '@spinajs/fs';
import { extname } from 'node:path';
import { pipeline } from 'node:stream/promises';

export async function storeSignedContract(body: NodeJS.ReadableStream, key: string): Promise<void> {
  const temp = getFs('fs-temp');
  const staged = temp.tmpname(extname(key));

  try {
    await pipeline(body, await temp.writeStream(staged));
    await getFs('contracts').upload(temp.resolvePath(staged), key, { exclusive: true });
  } finally {
    if (await temp.exists(staged)) {
      await temp.rm(staged);
    }
  }
}
```

3. Read files back as streams, so a large file never sits in memory. `download()` is there for tools that need a local path, such as `isOfMimetype()` from `@spinajs/fs`.

```ts sample
import { getFs, isOfMimetype } from '@spinajs/fs';
import { basename } from 'node:path';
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
    // download() stages the copy at the root of fs-temp.
    await getFs('fs-temp').rm(basename(local));
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant C as Caller
  participant T as fs-temp
  participant O as fsOneDriveTransfer
  participant G as Microsoft Graph
  C->>T: writeStream(staged) and pipe the body
  C->>O: upload(localPath, key, exclusive)
  O->>G: GET item (exclusive only)
  alt up to 4 MB
    O->>G: PUT item content
  else larger
    O->>G: POST createUploadSession
    O->>G: PUT byte ranges to the session URL
  end
  C->>T: rm(staged)
```

- `upload()` and `readStream()` are public methods of `fs`. They normalise the path, run the registered [middlewares](../../fs/07-middlewares.md), then call your `doUpload()` and `doReadStream()`. The subclass never overrides a public method: the base constructor throws `InvalidOperation` if it does.
- `LargeFileUploadTask.createUploadSession()` posts to `createUploadSession` and returns the session URL. `LargeFileUploadTask.upload()` reads the file through `StreamUpload` one range at a time and sends each range to that URL, so memory use stays at one range.
- `conflictBehavior: 'fail'` makes Graph refuse to overwrite an item that appeared after the `exists` check. The single `PUT` has no such guard.
- `doDownload()` stages the file under a `tmpname()` in `TempFs` (the `fs-temp` provider, looked up on first use) and returns its local path.

The members a subclass can use (`Client`, `Options`, `TempFs`, `Logger`) are listed in [OneDrive provider](../01-onedrive-provider.md#services-and-extension-points). Reading, writing, listing, `mkdir` and `rm` hooks are in [Extending the provider](../02-extending-the-provider.md#onedrive-provider-implement-file-operations).

## Variations

- **Report upload progress.** `LargeFileUploadTask` takes options with `rangeSize` and `uploadEventHandlers.progress`, called after each range:

```ts
const task = new LargeFileUploadTask(this.Client, file, session, {
  uploadEventHandlers: {
    progress: (range) => this.Logger.debug(`${destPath}: ${range?.maxValue ?? 0} of ${size} bytes sent`),
  },
});
```

- **Small content from memory.** For JSON or CSV built in code, implement `doWrite()` with a single `PUT`, as in [Extending the provider](../02-extending-the-provider.md#onedrive-provider-implement-file-operations), and call `write()` instead of staging a file.
- **Cap and hash the body while staging.** Put `ByteLimitStream` and `DigestStream` from `@spinajs/fs` between the body and the temp write stream: see [Store an upload with a size cap, a checksum and a type check](../../fs/recipes/02-store-an-upload.md).
- **A per-user OneDrive.** Build `item()` on `/users/{user}/drive/root` instead of `/drives/{drive}/root`, as `driveRoot()` does in [recipe 01](01-connect-a-drive.md).

## Pitfalls

- **Calling `writeStream()` anyway.** It rejects with `MethodNotImplemented` until a subclass implements `doWriteStream()`. Shared code that accepts any provider should stage and `upload()` for every provider, or catch `MethodNotImplemented`.
- **`exclusive` on small files is a check, then a write.** Two uploads of the same key at the same moment can both pass the check, and the second `PUT` overwrites the first. Use keys that cannot collide (ids, `tmpname()`) when that matters.
- **Treating the stream as a Node stream without converting it.** `ResponseType.STREAM` returns the fetch body. `Readable.fromWeb()` makes it a Node stream for `pipeline()` and `setEncoding()`.
- **Leaving downloads behind.** `download()` copies the whole file into `fs-temp`. Remove it when done, and turn on the temp provider's cleanup for the files a crash leaves.
- **Building item paths with `encodeURI()`.** It leaves `#` and `?` as they are, so the request for `Invoice #12.pdf` loses everything from `#` on. Encode each segment with `encodeURIComponent()`, as `item()` does, and pass plain paths to `upload()`.

## See also

- [Extending the provider](../02-extending-the-provider.md)
- [OneDrive provider](../01-onedrive-provider.md)
- [Connect a OneDrive or SharePoint drive and check it at boot](01-connect-a-drive.md)
- [Store an upload with a size cap, a checksum and a type check](../../fs/recipes/02-store-an-upload.md)
- [Streams](../../fs/12-streams.md)
