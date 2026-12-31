# Hand each occurrence to a queue worker

In emit mode the scheduler decides when, and a queue worker does the work: every occurrence emits one `QueueJob` with a job id derived from the occurrence, and the scheduler run mirrors the job's status, progress and result until it ends. Workers scale on their own, and the schedule still shows each occurrence as a run with its outcome.

## When to use

- The work is heavy or long and should run on dedicated worker processes, not on the replicas that run the loop.
- You already have a `@spinajs/queue` job for the work and only need it started on a timetable.
- A job must be started at most once per occurrence even when the emit is repeated: the job id is the same for the same occurrence.

## What you need

- Packages: `@spinajs/scheduler`, `@spinajs/queue` and a queue transport (for example `@spinajs/queue-stomp-transport`)
- A queue connection the job is routed to, and workers that consume it: [Events and jobs](../../queue/01-events-and-jobs.md), [Connections and routing](../../queue/02-connections-and-routing.md)
- The `queue_jobs` table readable from the scheduler process through the database connection `queue` (or a `db.Aliases.queue`): [Job tracking](../../queue/03-job-tracking.md)

## Steps

1. Write the job. The scheduler sets `SchedulerRunId`, `Schedule`, `ScheduledAt` (ISO string) and `Params` on it next to its `JobId`; declare the ones you read.
2. Declare the schedule with `emit: <JobClass>`. The schedule class needs no `execute()`.

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { Job, JobProgressCallback, QueueJob, QueueService } from '@spinajs/queue';
import { Schedule, ScheduledTask } from '@spinajs/scheduler';

@Job()
export class SendDailyDigest extends QueueJob {
  public SchedulerRunId: string;
  public ScheduledAt: string;
  public Params: Record<string, unknown>;

  public async execute(progress: JobProgressCallback) {
    await progress(50, { message: `digest for ${this.ScheduledAt}` });
    return { recipients: 340, run: this.SchedulerRunId };
  }
}

@Schedule('daily-digest', { cron: '0 8 * * *', timezone: 'Europe/Warsaw', emit: SendDailyDigest })
export class DailyDigest extends ScheduledTask {}

// In the worker process.
export async function startDigestWorker(): Promise<void> {
  // before the queue service, so that the database closes after the last jobs
  await DI.resolve(Orm);
  const queue = await DI.resolve(QueueService);
  await queue.consume(SendDailyDigest);
}
```

3. Route the job to the connection your workers consume, and set `emitTimeout` above the worst time a job can wait in the queue:

```ts sample
const config = {
  queue: {
    routing: {
      SendDailyDigest: { connection: 'jobs' },
    },
  },
  scheduler: {
    emitTimeout: '6h',
  },
};

export default config;
```

4. Watch the result as usual: `npx spinajs scheduler:runs daily-digest` shows each occurrence `emitted` while the job waits or runs, then `succeeded`, `failed` or `dead`.

## How it works

1. A loop replica claims the occurrence like any other, then emits one `SendDailyDigest` under the run's `run` span. The job id is a UUIDv5 of `daily-digest:<scheduled ISO time>` for timed and catch-up runs, and of `daily-digest:run:<run id>` for manual runs and retries.
2. The run ends `emitted` with the `JobId` recorded. Every loop replica's tick then mirrors the `queue_jobs` row onto the run: progress (capped at 99 until success), result and final status.
3. A job that fails for good fails the run; its error is grouped and counts toward health and `pauseAfterFailures` like a task error.
4. A run whose job row does not appear within `emitTimeout` (or the schedule's `timeout`, when longer) ends `failed` / `emit-timeout`.

See [Emit mode](../../../packages/scheduler/README.md#emit-mode).

## Variations

- **Manual runs with parameters.** Add a `params` schema to the schedule; `runNow('daily-digest', { params, triggeredBy })` emits a job whose `Params` holds them.
- **Per-tenant instances.** A run of a tenant's schedule instance gets a job id from a namespace of its own, and its key is prefixed with the tenant, so two tenants' runs of one occurrence never share a job id.
- **Retries.** Configure them on the queue side (the job's connection and transport); the queue's attempt count is what `ScheduleDead.Attempts` reports for an emit-mode run.

## Pitfalls

- **The schedule's `retry` is ignored** in emit mode, with a boot warning: the queue owns retries. `emit` cannot be combined with `runOn: 'all'` (boot fails).
- **`queue_jobs` must be readable** from the scheduler process. When it is not (no `queue` connection, or another database), mirroring is off with one warning and every emitted run fails after `emitTimeout`. The same happens to a job routed to a `BlackHoleQueueClient`.
- **The emit itself is bounded.** A send the transport has not settled within half of `leaseTtl` ends the run `failed`; a STOMP transport holds sends while the broker is down. The job may still be delivered later, and then the run does not mirror it.
- **Cancel does not recall the job.** Cancelling an `emitted` run ends the run; the worker may still execute the job.
- **A manual retry of a failed emit run sends a new job.** If the old job still runs, the work runs twice.
- **`retention` never purges an `emitted` run.** End a stuck one with `scheduler:cancel`.
- **`scheduler:run --local` stops at `emitted`** (exit 1): the CLI does not mirror queue jobs.

## See also

- [Emit mode](../../../packages/scheduler/README.md#emit-mode)
- [Events and jobs](../../queue/01-events-and-jobs.md)
- [Job tracking](../../queue/03-job-tracking.md)
- [Run a recurring job once across replicas](01-run-a-recurring-job.md)
