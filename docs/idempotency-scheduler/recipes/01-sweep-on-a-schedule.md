# Delete expired idempotency keys on a schedule

Every idempotent call leaves a row in `__idempotency`. A row whose reply expired, or whose claim lost its lease, is dead weight until something deletes it, and `@spinajs/idempotency` deletes nothing by itself. Import `@spinajs/idempotency-scheduler` once and the scheduler runs that clean-up for you: every `5m`, on one replica, batch after batch, with each run recorded.

## When to use

- The app uses `IdempotencyService` (an `@Idempotent()` route, a socket command, a queue consumer) with the default `OrmIdempotencyStore`, and already runs `@spinajs/scheduler`.
- The app runs on several replicas and the clean-up must not run on all of them at once.
- You want to see when the last clean-up ran, how many rows it deleted and whether it failed, from the same tools as your other jobs.

## What you need

- Packages: `@spinajs/idempotency-scheduler`, `@spinajs/idempotency`, `@spinajs/scheduler`
- The scheduler set up with its migrations applied: [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md)
- At least one process that resolves `Scheduler` (runs the loop)

## Steps

1. Install the package and import it in the app entry, before the boot. The import registers the builtin schedule `idempotency.sweep`; it also imports `@spinajs/idempotency`, so the ORM sees the `__idempotency` model and its migration.

```bash
npm install @spinajs/idempotency-scheduler
```

```ts sample
import '@spinajs/idempotency-scheduler';
import { DI } from '@spinajs/di';
import { Scheduler } from '@spinajs/scheduler';

export async function startJobs(): Promise<Scheduler> {
  const scheduler = await DI.resolve(Scheduler);
  process.once('SIGTERM', () => void DI.dispose());
  return scheduler;
}
```

2. Tune it in the configuration, if the defaults do not fit. `idempotency.sweepEvery` is the interval, `idempotency.sweepBatch` the rows one delete removes at most. A `scheduler.schedules` entry named `idempotency.sweep` overrides any option of the schedule, as for every other schedule; here it adds a retry, which the builtin schedule does not have.

```ts sample
import type { ConfigScheduleEntry } from '@spinajs/scheduler';
import { IDEMPOTENCY_SWEEP_SCHEDULE } from '@spinajs/idempotency-scheduler';

const schedules: ConfigScheduleEntry[] = [
  { name: IDEMPOTENCY_SWEEP_SCHEDULE, retry: { attempts: 3, delay: '30s' } },
];

const config = {
  idempotency: {
    sweepEvery: '1m',
    sweepBatch: 2000,
  },
  scheduler: { schedules },
};

export default config;
```

3. Check that it runs. Each run stores `{ swept, batches }` as its result, so the last few results show how much the table churns.

```ts sample
import { DI } from '@spinajs/di';
import { SchedulerService } from '@spinajs/scheduler';
import { IDEMPOTENCY_SWEEP_SCHEDULE } from '@spinajs/idempotency-scheduler';
import type { IdempotencySweepResult } from '@spinajs/idempotency-scheduler';

export async function idempotencySweepStatus() {
  const scheduler = await DI.resolve(SchedulerService);
  const schedule = await scheduler.getSchedule(IDEMPOTENCY_SWEEP_SCHEDULE);
  const { items } = await scheduler.listRuns({ schedule: IDEMPOTENCY_SWEEP_SCHEDULE, status: 'succeeded', limit: 10 });

  return {
    enabled: schedule.enabled,
    paused: schedule.paused,
    health: schedule.health,
    nextRunAt: schedule.nextRunAt,
    lastSuccessAt: schedule.lastSuccessAt,
    recent: items.map((run) => ({ at: run.finishedAt, ...(run.result as IdempotencySweepResult) })),
  };
}
```

The same from a terminal:

```bash
npx spinajs scheduler:show idempotency.sweep
npx spinajs scheduler:runs idempotency.sweep --limit 10
npx spinajs scheduler:run:show <run id>
```

## How it works

1. The import calls `registerBuiltinSchedule()`. When `ScheduleRegistry` resolves, after the Configuration, the factory builds the schedule: `every: idempotency.sweepEvery` (default `5m`), `runOn: 'leader'`, `overlap: 'skip'`, task `IdempotencySweepTask`. A `scheduler.schedules` entry of the same name is applied on top.
2. On each occurrence one replica claims the run, as for any schedule. An occurrence that comes while the previous sweep still runs is skipped.
3. `IdempotencySweepTask` resolves `IdempotencyService` and calls `sweepExpired(service, ctx.signal)`. It calls `IdempotencyService.sweep()`, which deletes at most `idempotency.sweepBatch` rows, until a call deletes nothing or `ctx.signal` aborts.
4. The run stores `{ swept, batches }` and logs `idempotency sweep: <swept> rows deleted in <batches> batches`. `batches` counts the last, empty call too.

A sweep deletes a completed key whose reply's `ttl` ended and a claim whose lease ended without a renewal (a replica that died). A key whose reply is still kept and a claim a running call keeps renewing stay. All times are database time. See [What a run deletes](../README.md#what-a-run-deletes) and [Sweeping](../../idempotency/README.md#sweeping).

## Variations

- **Switch it off** in one environment, for example a test database you reset anyway. The schedule stays listed and no longer fires:

```ts sample
import type { ConfigScheduleEntry } from '@spinajs/scheduler';

const schedules: ConfigScheduleEntry[] = [{ name: 'idempotency.sweep', enabled: false }];

export default { scheduler: { schedules } };
```

- **Stop it for a while without a deploy.** `npx spinajs scheduler:pause idempotency.sweep`, then `scheduler:resume idempotency.sweep`. See [Inspect, cancel, retry and pause runs](../../scheduler/recipes/05-operate-runs.md).
- **Get told when it keeps failing.** The schedule has health and error groups like any other: [Get alerted when a schedule keeps failing](../../scheduler/recipes/07-alert-on-failures.md).
- **Over HTTP.** `@spinajs/scheduler-http` serves the same reads and actions under `/scheduler/schedules/idempotency.sweep`; see [See its runs, trigger it, pause it](../README.md#see-its-runs-trigger-it-pause-it).

## Pitfalls

- **Imported too late, no schedule.** A lazy `import()` or an import inside a CLI command runs after `ScheduleRegistry` resolved, so `scheduler:list` does not show `idempotency.sweep`. Import the package at the top of the app entry.
- **No loop, no sweep.** A deployment where every process only resolves `SchedulerService`, or sets `scheduler.enabled: false`, never fires the schedule. Expired rows then pile up in `__idempotency`.
- **`sweepEvery` is a duration string.** `'90s'` and `'5m'` work; a number fails the Configuration at boot.
- **The sweep does not shorten a reply's life.** A key stored with `ttl: '24h'` stays for 24 hours whatever the interval. The table holds about one day of keys then; lower the `ttl` of the calls, not `sweepEvery`, to keep it smaller.
- **Runs skipped in a row** mean a sweep takes longer than `sweepEvery`. Raise `idempotency.sweepBatch` (fewer round trips) or the interval.

## See also

- [`@spinajs/idempotency-scheduler`](../README.md)
- [`@spinajs/idempotency` configuration](../../idempotency/README.md#configuration)
- [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md)
- [Sweep expired keys now and read what was deleted](02-sweep-now.md)
