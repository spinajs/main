# Exchange files with a partner over FTP

Deliver files into a partner's `incoming` folder so they never pick up a half-written file, and collect their replies from `outgoing` exactly once. The recipe also shows what FTP cannot do that local disk and S3 can, and how to work around it.

## When to use

- You send orders, invoices or reports to a partner's FTP server and fetch their confirmations.
- The partner's system polls the folder and would import a file while it is still uploading.
- A file you collected must not be imported again on the next run.

## What you need

- Packages: `@spinajs/fs`, `@spinajs/fs-ftp`, `@spinajs/di`
- An FTP provider named `ftp-partner`, a local provider named `local` and a local `fs-temp`: see [Connect to a partner's FTP server over TLS](01-connect-over-ftps.md).
- An agreement with the partner: their system ignores files ending in `.part`, and you may create an `outgoing/processed` folder.

## Steps

1. Deliver under a temporary name, then rename. `upload()` sends a local file and creates missing folders; `write()` sends a string or a buffer. `rename()` on the same server is one `RNFR`/`RNTO` pair, so the final name appears only when the content is complete.
2. Collect with `list()`, copy each reply to local disk, then rename it into `outgoing/processed` on the server. A file that fails half way stays in `outgoing` and is collected again on the next run.
3. Run every call on the provider with `await`, one after another. One FTP connection runs one command at a time.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { FileSystem, fs, fsService } from '@spinajs/fs';
import '@spinajs/fs-ftp';

@Injectable()
export class PartnerExchange {
  @FileSystem('ftp-partner')
  protected Partner: fs;

  @FileSystem('local')
  protected Local: fs;

  public async deliverFile(localPath: string, name: string): Promise<void> {
    await this.Partner.upload(localPath, `incoming/${name}.part`);
    await this.Partner.rename(`incoming/${name}.part`, `incoming/${name}`);
  }

  public async deliverText(name: string, body: string): Promise<void> {
    await this.Partner.write(`incoming/${name}.part`, body, 'utf-8');
    await this.Partner.rename(`incoming/${name}.part`, `incoming/${name}`);
  }

  public async collectReplies(): Promise<string[]> {
    const collected: string[] = [];
    await this.Partner.mkdir('outgoing/processed');

    // list() returns folder names too, including 'processed'
    const replies = (await this.Partner.list('outgoing')).filter((name) => name.endsWith('.xml'));

    for (const name of replies) {
      await this.Partner.copy(`outgoing/${name}`, `partner/replies/${name}`, this.Local);
      await this.Partner.rename(`outgoing/${name}`, `outgoing/processed/${name}`);
      collected.push(name);
    }

    return collected;
  }
}

export async function runExchange(orders: { no: string; xml: string }[]): Promise<string[]> {
  await DI.resolve(fsService);
  const exchange = await DI.resolve(PartnerExchange);

  for (const order of orders) {
    await exchange.deliverText(`order-${order.no}.xml`, order.xml);
  }

  return exchange.collectReplies();
}
```

4. Run `collectReplies()` on a schedule, for example every five minutes. See [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md).

## How it works

- Every call starts from the server root: `fsFTP` sends `cd ..` back to `/`, then `cd` to the file's folder. Paths are relative to the root whatever the previous call did.
- `upload()` and `write()` create missing parent folders with `ensureDir`, then send `STOR` with the file's base name. An existing file is overwritten.
- `rename()` sends `RNFR`/`RNTO` with both paths from the root. It does not create the target folder, so `collectReplies()` calls `mkdir()` first; `mkdir()` on an existing folder does nothing.
- `copy(path, dest, this.Local)` downloads the file into `fs-temp`, calls `Local.upload()` with the temp copy, and deletes the temp copy, also when the upload fails.
- `list()` returns plain names. Telling files from folders needs `stat()`, `exists()` or `isDir()`, and each of them lists the whole parent folder again. A name filter is cheaper in a busy folder.

Each method's FTP commands are in [File operations](../02-file-operations.md#method-reference).

## What FTP does differently

| You need | `fsNative` (local disk) | `fsS3` | `fsFTP` |
| --- | --- | --- | --- |
| `writeStream()` | Yes | Yes | Throws `MethodNotImplemented('fs ftp does not support writing streams')` |
| Calls in parallel on one provider | Yes | Yes | No: a second call closes the connection, and every call on the provider fails from then on |
| `read()` | Reads the file | Downloads to `fs-temp-s3`, reads, deletes the copy | Downloads to `fs-temp`, reads, deletes the copy |
| `resolvePath()`, `tmppath()` | Yes | Throw | Throw `MethodNotImplemented` |
| `signedUrl()` | Throws | With a `signer` | Throws `MethodNotImplemented` |

## Variations

- **Deliver a stream.** `writeStream()` throws on FTP, so the streaming pattern of [Store an upload](../../fs/recipes/02-store-an-upload.md) does not work against it. Write the stream into `fs-temp` first, then `upload()` the local file.

  ```ts sample
  import { pipeline } from 'stream/promises';
  import { getFs } from '@spinajs/fs';
  import '@spinajs/fs-ftp';

  export async function deliverStream(source: NodeJS.ReadableStream, name: string): Promise<void> {
    const temp = getFs('fs-temp');
    const partner = getFs('ftp-partner');
    const local = temp.tmppath('.csv');

    try {
      await pipeline(source, await temp.writeStream(local));
      await partner.upload(local, `incoming/${name}.part`);
      await partner.rename(`incoming/${name}.part`, `incoming/${name}`);
    } finally {
      await temp.rm(local);
    }
  }
  ```

- **Delete instead of archive.** ``this.Partner.move(`outgoing/${name}`, `partner/replies/${name}`, this.Local)`` downloads the file, stores it locally, then deletes it on the server.
- **Large downloads without a temp copy.** `readStream()` pipes the file straight to you. The download holds the connection until shortly after the stream ends; a call made before that closes it, and so does destroying the stream early. Use the [queue subclass](../03-extending-the-ftp-provider.md#serialize-concurrent-calls) for such an entry.
- **Parallel callers.** When several requests or jobs share the provider, serialise its calls in a subclass: [Serialize concurrent calls](../03-extending-the-ftp-provider.md#serialize-concurrent-calls).
- **Streaming uploads in a subclass.** [Add streaming uploads](../03-extending-the-ftp-provider.md#add-streaming-uploads) implements `writeStream()` on top of `fsFTP`.
- **Check a download against the partner's checksum.** `hash()` downloads to `fs-temp` and returns the checksum; see [Verify a download against the checksum the partner publishes](../02-file-operations.md#verify-a-download-against-the-checksum-the-partner-publishes).

## Pitfalls

- **`Promise.all()` over one provider.** The second call closes the connection: both fail, and so does every call after them until the process restarts. Loop with `await`, as `runExchange()` does.
- **`exists()` on a folder.** It returns `false` for a folder; use `dirExists()`.
- **Renaming onto an existing name.** Whether `RNTO` replaces the target depends on the server; some refuse with `550`. Give delivered and processed files unique names, eg. with the order number or a date.
- **A missing file.** `rm()`, `read()` and `copy()` fail with the raw `basic-ftp` `FTPError` (`550 ...`), not `IOFail`. Check with `exists()` first when the file may be gone.
- **`upload(..., { exclusive: true })` is not atomic.** `fsFTP` checks `exists()`, then sends `STOR`: another client can create the file in between. FTP has no create-if-absent; unique names are the safer guard.
- **A dropped connection.** After a timeout or socket error the `basic-ftp` client stays closed and every later call fails until the process restarts; `exists()` then answers `false`. Reconnect in a subclass: [Reconnect after the server drops an idle connection](../03-extending-the-ftp-provider.md#reconnect-after-the-server-drops-an-idle-connection).
- **`fs-temp` too small.** Every `read()`, `copy()` and cross-provider `move()` writes the whole file there first.

## See also

- [File operations](../02-file-operations.md): every method on FTP, step by step
- [Middlewares on the FTP provider](../04-middlewares-on-the-ftp-provider.md): make a partner server read-only or audit every transfer
- [Build a zip export in a temp file system](../../fs/recipes/03-zip-export-with-temp-files.md): bundle files before you deliver them
- [Connect to a partner's FTP server over TLS](01-connect-over-ftps.md)
