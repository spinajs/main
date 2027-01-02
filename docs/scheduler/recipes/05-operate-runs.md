# Inspect, cancel, retry and pause runs

Everything an operator does with jobs goes through `SchedulerService`: list schedules with their health, read a run with its steps and logs, cancel it, retry failed runs, pause a schedule, and close error groups. The `scheduler:*` CLI commands and the HTTP endpoints of `@spinajs/scheduler-http` call the same methods, so a script, an admin page and a terminal see and do the same things. Each action records who took it.

## When to use

- You are building an admin page or an ops script for background jobs.
- A schedule fails after a deploy: you need its errors, then a retry of every failed run once it is fixed.
- A job must stop for a while (a partner's API is down) without a deploy.

## What you need

- Packages: `@spinajs/scheduler`; for HTTP, `@spinajs/scheduler-http`
- The ORM booted with the scheduler migrations applied. The service does not need the scheduler loop.

## Steps

1. Resolve `SchedulerService`. Every action takes a `triggeredBy` (`{ kind: 'user' | 'service' | 'token' | 'system', id, name? }`), stored on the run and written to the audit log line.
2. Read: `listSchedules()`, `getSchedule(name)`, `listRuns(filter)`, `getRun(id)`, `listErrors(filter)`.
3. Act: `cancel`, `retry`, `retryFailed`, `pause`, `resume`, `setErrorStatus`, `prune`.

```ts sample
import { DI } from '@spinajs/di';
import { SchedulerService } from '@spinajs/scheduler';
import type { TriggeredBy } from '@spinajs/scheduler';

const ops: TriggeredBy = { kind: 'user', id: '7', name: 'on-call' };

export async function failingSchedules() {
  const scheduler = await DI.resolve(SchedulerService);
  const schedules = await scheduler.listSchedules();
  return schedules
    .filter((s) => s.health !== 'ok')
    .map((s) => ({ name: s.name, health: s.health, failures: s.consecutiveFailures, lastRun: s.lastRun?.status }));
}

export async function whyDidItFail(schedule: string) {
  const scheduler = await DI.resolve(SchedulerService);
  const { items } = await scheduler.listRuns({ schedule, status: ['failed', 'dead'], limit: 1 });
  if (items.length === 0) return null;

  const run = await scheduler.getRun(items[0].id);
  return {
    error: run.error?.message,
    failedStep: run.steps.find((s) => s.status === 'failed')?.name,
    attempts: run.attempts.map((a) => `${a.attempt}: ${a.status}`),
    lastLogs: run.logs.slice(-5),
  };
}

export async function afterTheFix(schedule: string, brokenSince: Date) {
  const scheduler = await DI.resolve(SchedulerService);

  for (const group of await scheduler.listErrors({ schedule, status: 'open' })) {
    await scheduler.setErrorStatus(group.fingerprint, 'resolved', { triggeredBy: ops });
  }

  const { runIds } = await scheduler.retryFailed(schedule, brokenSince, { triggeredBy: ops });
  return runIds;
}

export async function holdWhilePartnerIsDown(schedule: string, down: boolean) {
  const scheduler = await DI.resolve(SchedulerService);
  return down
    ? scheduler.pause(schedule, { triggeredBy: ops, hard: true })
    : scheduler.resume(schedule, { triggeredBy: ops });
}
```

4. Or do the same from a terminal. Every command accepts `--json`; exit codes are `0` ok, `1` run did not succeed or unexpected error, `2` invalid parameters, `3` conflict or invalid state, `4` not found.

| Task | Command |
| --- | --- |
| Schedules, next run, pause state, health | `npx spinajs scheduler:list` |
| One schedule with recent runs and open errors | `npx spinajs scheduler:show <name>` |
| Recent failed runs | `npx spinajs scheduler:runs <name> --status failed --limit 20` |
| A run with attempts, steps, logs, error and result | `npx spinajs scheduler:run:show <id>` (`--follow` while it runs) |
| Cancel | `npx spinajs scheduler:cancel <id>` |
| Retry one run, from a step | `npx spinajs scheduler:retry <id> --from-step <step>` |
| Retry every failed run since a time | `npx spinajs scheduler:retry --schedule <name> --failed-since <time>` |
| Pause, also refusing manual runs / resume | `npx spinajs scheduler:pause <name> --hard` / `npx spinajs scheduler:resume <name>` |
| Error groups / close one | `npx spinajs scheduler:errors <name>` / `npx spinajs scheduler:errors:resolve <fingerprint>` |
| Purge old runs and orphaned schedules | `npx spinajs scheduler:prune` |

## How it works

- **Cancel** ends a `queued`, `retrying` or `emitted` run at once and flags a `running` one; the replica holding it aborts `ctx.signal` on its next heartbeat. A cancelled run ends `aborted` / `cancelled`, never retries and never counts as a failure.
- **Retry** creates a new run linked to the old one (`parentRunId`), at attempt `parent + 1`, with the schedule's full automatic retry budget again. It resumes when the schedule is `resumable`, or when `fromStep` is given. `retryFailed` creates one retry per failed run in the window, executed one at a time.
- **Pause** stops timed firing; manual runs and retries still work. `hard: true` also refuses `runNow`, `retry` and `retryFailed` with `SchedulePaused`. **Resume** clears either pause, resets the consecutive-failure count and moves a past `NextRunAt` to the next occurrence, so missed occurrences are not replayed.
- **Error groups** collect every failed attempt's error by schedule, error name, normalized message and top stack frame. A resolved group that sees the error again reopens as a regression and sends `ScheduleErrorRegressed`.

See [Manual runs, cancel, pause](../../../packages/scheduler/README.md#manual-runs-cancel-pause), [Error groups and health](../../../packages/scheduler/README.md#error-groups-and-health) and [CLI](../../../packages/scheduler/README.md#cli).

## Variations

- **Refuse or record actions.** A `SchedulerActionHook` wraps every action taken through the service, so it sees every CLI command and HTTP call too. Throw before `next()` to refuse; inspect the result after it:

```ts sample
import { Injectable } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { SchedulerActionHook } from '@spinajs/scheduler';
import type { SchedulerActionDetails, SchedulerActionInfo } from '@spinajs/scheduler';

const PROTECTED = new Set(['billing-close-month']);

@Injectable(SchedulerActionHook)
export class ProtectBilling extends SchedulerActionHook {
  public async aroundAction(
    info: SchedulerActionInfo,
    next: () => Promise<SchedulerActionDetails>,
  ): Promise<SchedulerActionDetails> {
    const schedule = info.request.schedule;
    if (typeof schedule === 'string' && PROTECTED.has(schedule) && info.triggeredBy.kind !== 'user') {
      throw new Forbidden(`${info.action} on ${schedule} needs a user, not ${info.triggeredBy.kind}:${info.triggeredBy.id}`);
    }
    const details = await next();
    console.log(`${info.triggeredBy.kind}:${info.triggeredBy.id} ${info.action}`, details);
    return details;
  }
}
```

  Actions and their `request` fields are listed in [Action hooks](../README.md#action-hooks). `@spinajs/audit-scheduler` ships a hook that writes each action to the audit trail: [Operator actions](../../audit-scheduler/01-operator-actions.md).
- **Over HTTP with live updates.** `@spinajs/scheduler-http` serves these calls with the `scheduler:read`, `scheduler:run` and `scheduler:manage` permissions, and a Server-Sent Events stream per run and per schedule; see its [README](../../scheduler-http/README.md). Point `scheduler.cli.http.baseUrl` at it and `--follow` in the CLI reads that stream.
- **Watch a whole schedule.** `subscribe({ schedule: name }, listener)` streams the events of every run of a schedule from any replica.

## Pitfalls

- **Cancel is a request, not a kill.** A task that ignores `ctx.signal` keeps running until it returns; one that succeeds before it notices the cancel stays `succeeded`.
- **Cancelling an emitted run does not recall its queue job.** The worker may still run it.
- **Retrying can repeat work.** A retry of a failed emit run sends a new job; if the old job still runs, the work runs twice.
- **Pause is per schedule row, not per process.** Pausing from the CLI stops firing on every replica from the next tick; there is nothing to restart.
- **`listRuns` returns at most 500 items** per page (default 50). Page with `offset`. Over HTTP the body is the array of runs, and the total and the links to the other pages are in [headers](../../scheduler-http/01-endpoints.md#runs).

## See also

- [Using the service](../../../packages/scheduler/docs/configuration.md#using-the-service)
- [Action hooks](../README.md#action-hooks)
- [Retry a failed job and resume where it stopped](02-retry-and-resume.md)
- [Get alerted when a schedule keeps failing](07-alert-on-failures.md)
