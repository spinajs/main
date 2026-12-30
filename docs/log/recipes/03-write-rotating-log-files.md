# Write log files that rotate and clean up after themselves

Write the application log to a file, archive it every night, zip the archives, and delete old ones by count and by age. Errors reach the disk at once, and nothing buffered is lost on shutdown.

## When to use

- A server or a desktop app has no log collector, and the logs must live on disk.
- Disk use must stay bounded without a `logrotate` job.
- Archives should go to another disk or another storage provider (S3, FTP) than the active file.

## What you need

- Packages: `@spinajs/log`, `@spinajs/fs`, `@spinajs/configuration`, `@spinajs/di`
- An fs provider for the log files. The package ships `fs-log-default`, a local provider rooted at the working directory; configure your own for real deployments. See [`@spinajs/fs` providers](../../fs/01-providers-and-configuration.md).
- The bootstrap loop in your entry file (`DI.resolve(Array.ofType(Bootstrapper))`), so buffered lines are flushed when the process exits cleanly.

## Steps

1. Add an fs provider for the active logs, and one for archives when they go elsewhere.
2. Declare a `FileTarget` (text lines) and name the provider in `options.fs`. Use `JsonFileTarget` instead for NDJSON.
3. Choose when to rotate: `archiveStrategy: 'CronLogArchiveStrategy'` with a 6-field cron (`rotate`, seconds first), or the default `SizeLogArchiveStrategy` with `maxSize`.
4. Choose what to keep: `retentionStrategies` runs each named strategy after every rotation, in order. `CountLogRetentionStrategy` keeps the newest `maxArchiveFiles`; `AgeLogRetentionStrategy` deletes archives older than `maxAge` seconds.
5. Wrap the file target in `AutoFlushTarget`, so an `error` or worse is written at once instead of waiting for the buffer.

```js title="config/logger.prod.js"
export default {
  fs: {
    providers: [
      { service: 'fsNative', name: 'logs-hot', basePath: '/var/log/shop' },
      { service: 'fsNative', name: 'logs-archive', basePath: '/mnt/archive/shop' },
    ],
  },
  logger: {
    targets: [
      {
        name: 'App',
        type: 'AutoFlushTarget',
        options: {
          flushLevel: 'error',
          target: {
            name: 'AppFile',
            type: 'FileTarget',
            layout: '${utcdatetime} ${level} ${message}${?error} Exception: ${error:stack}${/error} (${logger})',
            options: {
              fs: 'logs-hot',
              path: 'app.log',
              archiveFs: 'logs-archive',
              archivePath: 'app',
              archiveStrategy: 'CronLogArchiveStrategy',
              rotate: '0 0 0 * * *',
              compress: true,
              retentionStrategies: ['CountLogRetentionStrategy', 'AgeLogRetentionStrategy'],
              maxArchiveFiles: 30,
              maxAge: 30 * 24 * 60 * 60,
            },
          },
        },
      },
    ],
    rules: [{ name: '*', level: 'info', target: 'App' }],
  },
};
```

6. Boot with the bootstrap loop, and drain the buffers yourself on signals: `beforeExit` does not run for `process.exit()` or a signal.

```ts sample
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Log } from '@spinajs/log';

async function main() {
  await DI.resolve(Configuration);
  for (const bootstrapper of await DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }

  const log = DI.resolve(Log, ['shop']);

  const shutdown = async (signal: string) => {
    log.info({ signal }, 'received ${signal}, shutting down');
    await Log.flushAll();
    await DI.dispose();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  log.info({ port: 8080 }, 'shop started on port ${port}');
}

void main();
```

At midnight the active `app.log` is renamed to `archived_app_<n>.log`, moved to `/mnt/archive/shop/app`, zipped, and the raw copy removed. Then archives past the 30 newest or older than 30 days are deleted.

## How it works

- `FileTarget` formats each entry and puts the line into a queue. The queue is appended to the file when `maxBufferSize` lines (default `100`) are waiting or every `flushInterval` ms (default `1000`). A failed append puts the lines back and is retried on the next flush.
- Every file target owns a `LogArchiveService`. It starts the rotation strategy named in `archiveStrategy`; the strategy calls back when a rotation is due. Rotation runs under the same write lock as appends, so a rename never races a write.
- Retention strategies see only the archives of their own log file in the archive directory, so other files there, also the archives of another file target, are safe. Paths with placeholders have [a limit](../06-file-rotation-and-retention.md#important-behaviour).
- The flush and rotation timers are `unref()`'d: they never keep the process alive. `LogBotstrapper` adds a `beforeExit` hook that runs `Log.flushAll()` on a clean exit.
- Defaults for every file target come from `logger.file`; a target's `options` override them.

See [File target](../05-file-target.md) and [File rotation and retention](../06-file-rotation-and-retention.md) for every option and default.

## Variations

- **Rotate by size.** Leave out `archiveStrategy`: the default `SizeLogArchiveStrategy` checks every `archiveInterval` seconds (default `60`) and rotates past `maxSize` bytes (default `1048576`).
- **One file per day.** The configuration above gives one archive per day: a fixed `path` with `rotate: '0 0 0 * * *'`. A date in the path (`app_${date:yyyy_MM_dd}.log`) also switches files at midnight, but the files of earlier days are never archived or deleted.
- **Defaults for all file targets.** Set them once under `logger.file`, eg. `file: { maxBufferSize: 500, compress: true }`.
- **NDJSON for a collector.** `type: 'JsonFileTarget'` writes `{ time, severityNumber, ...fields }` per line and ignores `layout`.
- **Your own rotation rule.** Subclass `LogArchiveStrategy` (eg. rotate at midnight or past a size, whichever comes first) and name the class in `archiveStrategy`. See [Custom rotation strategy](../06-file-rotation-and-retention.md#custom-rotation-strategy-rotate-at-midnight-or-when-too-big).
- **Move old archives instead of deleting them.** A custom `LogRetentionStrategy` can move archives to cold storage. See [Custom retention strategy](../06-file-rotation-and-retention.md#custom-retention-strategy-move-old-archives-to-cold-storage).

## Pitfalls

- **`${logger}` in `path` is the target name.** `path: 'log_${logger}.txt'` writes `log_AppFile.txt` for every logger. Declare one file target per file and route loggers to it with rules.
- **Wrapping a file target in `RetryingTarget` does nothing.** File targets never reject a write; they retry internally. Use `AutoFlushTarget` for durability.
- **A missing `rotate` with `CronLogArchiveStrategy`**, or an unknown strategy name, fails the target's init: lines are still written, but the file never rotates. The error goes to the `LogFileTarget` logger, so route that logger to a console too.
- **A strategy class without `@NewInstance()`** is a singleton: two file targets share one schedule, and the second `start()` stops the first.
- **Lines lost on a hard exit.** A `process.exit()`, a signal or a crash skips `beforeExit`. Call `await Log.flushAll()` in those paths, as in the sample.

## See also

- [File target](../05-file-target.md)
- [File rotation and retention](../06-file-rotation-and-retention.md)
- [Wrapper targets](../07-wrapper-targets.md)
- [Bootstrap, flushing and shutdown](../14-bootstrap-flushing-and-shutdown.md)
- [Send logs to different places per environment](02-route-logs-per-environment.md)
