# Build a zip export in a temp file system

Write the files of an export into a temp file system, zip them, send or keep the archive, and let a cleanup strategy delete whatever a crashed job left behind. The same code works when the temp files live on local disk or in a bucket.

## When to use

- A user downloads a report, an invoice batch or a data export as one zip file.
- A job needs scratch files that must not pile up on disk.
- An archive must end up in permanent storage after it was built.

## What you need

- Packages: `@spinajs/fs`
- A temp provider named `fs-temp` on its own backend, with cleanup on. `fsNative.zip()` and the `zip()` helper write to `fs-temp` when you name no destination.

```ts sample
const config = {
  fs: {
    defaultProvider: 'exports',
    providers: [
      { service: 'fsNative', name: 'exports', basePath: './data/exports' },
      { service: 'fsNative', name: 'fs-temp-local', basePath: './data/temp' },
      {
        service: 'fsTemp',
        name: 'fs-temp',
        provider: 'fs-temp-local',
        cleanup: true,
        maxFileAge: 2 * 60 * 60,
      },
    ],
  },
};

export default config;
```

## Steps

1. Take a unique folder name with `tmpname()` and write the export's files into it.
2. Zip them with `zip()`. A plain file path is added under its base name, a `[sourcePath, entryName]` tuple under the name you give. A plain directory path adds the directory's content at the root of the archive.
3. Use the `IZipResult`: `asStream()`, `asBase64()` or `asFilePath()`.
4. Remove the scratch folder and, once the archive is sent, call `unlink()` on the result. Whatever you forget, the cleanup strategy deletes after `maxFileAge` seconds.

```ts sample
import { getFs, IZipResult } from '@spinajs/fs';
import type { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

interface Order {
  Id: number;
  Total: number;
}

export async function zipOrders(orders: Order[]): Promise<IZipResult> {
  const temp = getFs('fs-temp');
  const dir = temp.tmpname();

  await temp.mkdir(dir);
  try {
    await temp.write(`${dir}/orders.json`, JSON.stringify(orders), 'utf-8');
    await temp.write(`${dir}/summary.txt`, `${orders.length} orders`, 'utf-8');

    return await temp.zip([
      [`${dir}/orders.json`, 'data/orders.json'],
      [`${dir}/summary.txt`, 'README.txt'],
    ]);
  } finally {
    await temp.rm(dir);
  }
}

export async function sendOrders(orders: Order[], response: Writable): Promise<void> {
  const archive = await zipOrders(orders);
  try {
    await pipeline(archive.asStream(), response);
  } finally {
    await archive.unlink();
  }
}
```

5. To keep the archive, zip straight into a permanent provider: pass it as `dstFs` with a file name. Create the target folder first.

```ts sample
import { getFs } from '@spinajs/fs';

export async function archiveMonth(month: string): Promise<string> {
  const temp = getFs('fs-temp');
  const exports = getFs('exports');

  const dir = temp.tmpname();
  await temp.mkdir(dir);
  await temp.write(`${dir}/report.csv`, 'id;total\n1;100\n', 'utf-8');

  await exports.mkdir('monthly');
  const archive = await temp.zip([dir], exports, `monthly/${month}.zip`);
  await temp.rm(dir);

  return archive.asFilePath();
}
```

## How it works

```mermaid
sequenceDiagram
  participant Job
  participant Temp as fs-temp (fsTemp)
  participant Disk as fs-temp-local (fsNative)
  participant Strategy as MaxAgeTempCleanupStrategy
  Job->>Temp: write, zip
  Temp->>Disk: same call, inside the action
  Disk-->>Job: IZipResult
  loop every cleanupInterval
    Strategy->>Disk: list root, rm entries older than maxFileAge
  end
```

- `fsTemp` keeps no files: every call goes to the backend named in `provider`. Middlewares see the call once, on `fs-temp`.
- With `cleanup: true`, `fsTemp.resolve()` starts the strategy named in `cleanupStrategy` (default `MaxAgeTempCleanupStrategy`, every `cleanupInterval` ms, default 10 minutes). It deletes first-level entries of the backend root older than `maxFileAge` seconds (default 3600).
- `zip()` on `fsTemp` writes the archive to the temp provider itself, named `<uuid>.zip` unless you pass `dstFile`. Every source must exist, or `zip()` throws one `IOFail` listing the missing paths.

See [Temp file system](../04-temp-file-system.md), [Temp cleanup strategies](../05-temp-cleanup-strategies.md) and [Zip and unzip](../02-file-operations.md#zip-and-unzip).

## Variations

- **Temp files on S3 in production.** Point `fs-temp` at an `fsS3` provider and keep the code. See [Temp file system](../04-temp-file-system.md#services-and-extension-points).
- **A nightly sweep.** `cleanupStrategy: 'CronTempCleanupStrategy'` with `cleanupCronExpression: '0 30 2 * * *'` sweeps on a cron schedule instead of an interval.
- **Your own policy.** Subclass `TempCleanupStrategy`, register it with `@Injectable(TempCleanupStrategy)` and `@NewInstance()`, and name the class in `cleanupStrategy`. See [Custom strategy: cap temp storage size](../05-temp-cleanup-strategies.md#custom-strategy-cap-temp-storage-size).
- **Unzip an uploaded archive.** `temp.unzip('incoming.zip', 'extracted')` checks every entry first and refuses, writing nothing, an archive with an entry outside the destination, an absolute name or a link. It does not limit the extracted size: check an untrusted archive's size first.
- **Move a single temp file to storage.** `temp.move(name, 'reports/2026-12.csv', getFs('exports'))` copies it to the other provider and deletes the temp file.

## Pitfalls

- **A temp backend that shares its root with real data.** The sweep deletes every first-level entry older than `maxFileAge` in that root. Give the backend its own `basePath` or bucket.
- **`cleanup` is off by default.** Set `cleanup: true`, or nothing is ever deleted.
- **`maxFileAge` shorter than your slowest job** deletes files the job still reads.
- **A `dstFile` in a missing folder.** `zip()` opens a plain write stream on the destination, which does not create parent directories, and rejects with `IOFail`. `mkdir()` the folder first.
- **`asStream()`, `asBase64()` and `asFilePath()` read a local path**, so they need a destination with local paths.
- **Forgetting `await` on `unlink()`.** It returns a promise; an error in it is lost otherwise.

## See also

- [Temp file system](../04-temp-file-system.md)
- [Temp cleanup strategies](../05-temp-cleanup-strategies.md)
- [File operations](../02-file-operations.md#zip-and-unzip)
- [Store files by purpose with named providers](01-named-providers.md)
