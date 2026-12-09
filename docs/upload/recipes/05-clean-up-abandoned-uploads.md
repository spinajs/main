# Clean up abandoned uploads

Users close the tab halfway through, servers crash during assembly, and finished sessions pile up. `UploadSweeper` expires sessions nobody finished, removes their parts, releases stuck assemblies, re-sends final events whose emit failed, and purges finished sessions after a retention period. Run it on a schedule.

## When to use

- Always, in every app that accepts uploads: without it, parts of abandoned sessions stay on disk forever.
- You want to tune how long unfinished uploads may wait and how long finished sessions stay readable.

## What you need

- Packages: `@spinajs/upload`, and `@spinajs/scheduler` for the scheduled task (or cron for the CLI command)
- The upload tables migrated; see [Accept large files with resumable uploads](01-resumable-uploads.md).

## Steps

1. Import the scheduler subpath once, in a module that runs at boot. It registers `UploadSweepTask` under the schedule `upload.sweep`: every `upload.sweeper.every`, on one node of a cluster (`runOn: 'leader'`), skipping a run while the previous one is still going.

```ts
import '@spinajs/upload/scheduler';
```

2. Tune the sweeper and, when you need to, the schedule itself.

```ts
// config/upload.ts in your app
export default {
  upload: {
    limits: { sessionTtl: '12h' },
    sweeper: { every: '10m', retainFinished: '3d' },
    assembly: { staleAfter: '45m' },
  },
  scheduler: {
    // overrides the options of the decorated task by its schedule name
    schedules: [{ name: 'upload.sweep', retry: { attempts: 3, delay: '1m' } }],
  },
};
```

3. Without the scheduler, run the command from cron instead. It loads your config files, sweeps once, prints the counts and exits with code `1` when an item failed.

```sh
npx spinajs upload:sweep
```

4. Or call the sweeper from a maintenance job you already run:

```ts sample
import { DI } from '@spinajs/di';
import { UploadSweeper } from '@spinajs/upload';
import type { SweepResult } from '@spinajs/upload';

/** Your metrics sink. */
declare function recordGauge(name: string, value: number): void;

export async function nightlyMaintenance(signal: AbortSignal): Promise<SweepResult> {
  const sweeper = await DI.resolve(UploadSweeper);
  const result = await sweeper.sweep({ signal });
  recordGauge('uploads.expired', result.expired);
  recordGauge('uploads.purged', result.purged);
  // objects whose removal failed keep their rows and are tried again on the next run
  recordGauge('uploads.kept_blobs', result.keptBlobs);
  if (result.errors > 0) throw new Error(`upload sweep: ${result.errors} item(s) failed`);
  return result;
}
```

## How it works

One `sweep()` runs seven steps in this order:

1. Remove objects marked `garbage` (refused or replaced parts, failed assemblies).
2. Reclaim objects still `writing` after `upload.assembly.staleAfter` (a crashed or very slow write).
3. Release assembly claims older than `staleAfter`, so the client can complete again.
4. Expire `open` sessions past `expiresAt` and remove their parts (`UploadExpired`).
5. Emit again every final event whose emit failed, once `staleAfter` has passed.
6. Purge completed sessions past `retainFinished`: their parts go, the row and the merged file stay.
7. Delete failed, aborted and expired sessions past `retainFinished`, with every object they still have.

Every change is a conditional `UPDATE` or `DELETE`, so two sweeps at once (cron next to the scheduler) only find less to do. Objects are found through the `upload_blobs` rows, never by listing storage. See [Sweeper](../11-sweeper.md) for the full rules and `SweepResult`.

## Variations

- **Sweep more often or less.** `upload.sweeper.every` sets the interval; a `scheduler.schedules` entry named `upload.sweep` can set `every` too.
- **Keep finished sessions readable longer.** Raise `upload.sweeper.retainFinished`. After the purge, a failed, aborted or expired session answers `404` `upload.not_found`.
- **Large backlogs.** `upload.sweeper.batch` (default `200`) sets the rows read per query.
- **Watch it.** The sweeper emits `UploadExpired`, `UploadAssemblyReleased` and `UploadPurged`; route them to a queue to audit cleanup. See [Events](../09-events.md).

## Pitfalls

- **`staleAfter` too short breaks slow uploads.** A part or an assembly that takes longer is reclaimed, and the client gets `409` `upload.part_lost` or `upload.file_lost`. Set it above your slowest part transfer and assembly.
- **Keep `every` well below `staleAfter`**, so a stuck claim is released soon after it goes stale.
- **A failed final emit waits for `staleAfter`** before the sweeper sends it again: 30 minutes or more with the defaults.
- **Do not add the package's `lib` folder to `system.dirs.schedules`.** Import the subpath; a directory scan would import every file of the package.
- **The CLI is its own process.** It reads your config files but not your app's entry module: define providers, the connection and the queue routes in config, and import provider packages such as `@spinajs/fs-s3` from a config module.
- **The CLI refuses to start while a migration is pending.** Run `npx spinajs migrate-up` first.

## See also

- [Sweeper](../11-sweeper.md)
- [Configuration](../02-configuration.md)
- [Integrity](../03-integrity.md#blob-tracking)
- [Keep parts on local disk and files in a bucket per tenant](04-choose-storage-per-tenant.md)
