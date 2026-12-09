# Get alerted when a schedule keeps failing

The scheduler tracks the health of every schedule and reports failures in three ways: queue events you route to your alerting, lifecycle listeners called in process, and Prometheus metrics. A schedule can also pause itself after a number of failed runs in a row, so a broken job stops hammering a system that is down.

## When to use

- Someone must be told when a nightly job fails, without watching the CLI.
- A job that fails ten times an hour should stop until someone looks at it.
- You want dashboards of run durations, lag and failure counts per schedule.

## What you need

- Packages: `@spinajs/scheduler`, `@spinajs/queue` (events); for metrics, `@spinajs/telemetry`
- For events, a queue connection to send them to: [Connections and routing](../../queue/02-connections-and-routing.md)

## Steps

1. Let the schedule pause itself: `pauseAfterFailures: n` pauses it after `n` consecutive failed runs.

```ts sample
import { RunContext, Schedule, ScheduledTask } from '@spinajs/scheduler';

@Schedule('sync-partner-catalog', {
  every: '15m',
  retry: { attempts: 3, delay: '1m' },
  timeout: '10m',
  pauseAfterFailures: 4,
})
export class SyncPartnerCatalog extends ScheduledTask {
  public async execute(ctx: RunContext) {
    return ctx.step('sync', async () => ({ products: 0 }));
  }
}
```

2. Route the failure events to a real connection. All seven scheduler events go to the black-hole connection `scheduler-empty-queue` until you route them.

```ts sample
const config = {
  queue: {
    routing: {
      ScheduleRunFailed: { connection: 'alerts' },
      ScheduleDead: { connection: 'alerts' },
      SchedulePausedByFailures: { connection: 'alerts' },
      ScheduleErrorRegressed: { connection: 'alerts' },
    },
  },
};

export default config;
```

3. Consume them where alerts are sent. Events are broadcast, so every consumer gets each one.

```ts sample
import { DI } from '@spinajs/di';
import { QueueService } from '@spinajs/queue';
import { ScheduleErrorRegressed, SchedulePausedByFailures, ScheduleRunFailed } from '@spinajs/scheduler';

async function page(text: string): Promise<void> {
  console.error(text);
}

export async function startSchedulerAlerts(): Promise<void> {
  const queue = await DI.resolve(QueueService);

  await queue.consume<ScheduleRunFailed>(ScheduleRunFailed, async (e) => {
    await page(`${e.Schedule} run ${e.RunId} ended ${e.Status} at attempt ${e.Attempt}: ${e.Error?.name ?? ''} ${e.Error?.message ?? ''}`);
  });

  await queue.consume<SchedulePausedByFailures>(SchedulePausedByFailures, async (e) => {
    await page(`${e.Schedule} paused itself after ${e.ConsecutiveFailures} failed runs; resume it with scheduler:resume`);
  });

  await queue.consume<ScheduleErrorRegressed>(ScheduleErrorRegressed, async (e) => {
    await page(`resolved error ${e.Fingerprint} of ${e.Schedule} is back in run ${e.RunId}: ${e.Error.message}`);
  });
}
```

## How it works

1. A run that ends `failed`, `dead` or `aborted` by `timeout` counts as a consecutive failure. An abort by `shutdown`, a lost or expired lease, or a cancel is neutral. A success resets the count. Retried attempts do not count until the run ends.
2. `ScheduleRunFailed` follows the same rule, so a deploy that shuts replicas down sends no failure events. `ScheduleDead` is sent when a run used up its retries.
3. With `pauseAfterFailures: n`, the `n`-th counted failure pauses the schedule (`pausedReason: 'failures'`, `health: 'paused-by-failures'`) and sends `SchedulePausedByFailures`. Manual runs still work; `resume` clears the pause and the count.
4. Events are fire-and-forget: a broker that is down never delays or fails a run. At most 10 000 sends wait at a time; beyond that new events are dropped with one warning.

See [Error groups and health](../../../packages/scheduler/README.md#error-groups-and-health) and [Signals](../../../packages/scheduler/README.md#signals).

## Variations

- **React in process, without a broker.** A `SchedulerLifecycleListener` is told when a run starts, is retried, ends, and when a schedule pauses itself. It is never awaited by the run and cannot change it.

```ts sample
import { Injectable } from '@spinajs/di';
import { SchedulerLifecycleListener } from '@spinajs/scheduler';
import type { SchedulerLifecycleEvent } from '@spinajs/scheduler';

@Injectable(SchedulerLifecycleListener)
export class SlowRunWarning extends SchedulerLifecycleListener {
  public async on(event: SchedulerLifecycleEvent): Promise<void> {
    if (event.type === 'run.finished' && event.status === 'succeeded' && (event.durationMs ?? 0) > 10 * 60_000) {
      console.warn(`${event.run.schedule} run ${event.run.runId} took ${Math.round((event.durationMs ?? 0) / 60_000)} min`);
    }
    if (event.type === 'schedule.paused') {
      console.warn(`${event.schedule} paused after ${event.consecutiveFailures} failures (tenant ${event.tenant ?? 'global'})`);
    }
  }
}
```

  Event fields and delivery rules: [Lifecycle listeners](../README.md#lifecycle-listeners). `@spinajs/audit-scheduler` uses one to record run outcomes: [Run outcomes](../../audit-scheduler/02-run-outcomes.md).
- **Metrics.** With `@spinajs/telemetry`, `/metrics` renders `scheduler_runs_total{name,status,trigger}`, `scheduler_run_duration_seconds{name}`, `scheduler_step_duration_seconds{name,step}`, `scheduler_lag_seconds{name}`, `scheduler_retries_total{name}` and `scheduler_consecutive_failures{name}`. See [Setup and configuration](../../telemetry/01-setup-and-configuration.md).
- **Poll health.** `SchedulerService.listSchedules()` returns `health` (`ok`, `failing`, `paused-by-failures`), `consecutiveFailures` and `lastSuccessAt` for each schedule, from the database, the same on every replica.
- **Traces.** Each attempt runs under a `run <schedule>` span with a `step <name>` child per step; a failing step and run carry the error's class name. See [Tracing](../README.md#tracing).

## Pitfalls

- **Unrouted events go nowhere.** Without `queue.routing` entries the events reach `scheduler-empty-queue`, a black hole.
- **Alert on stored health, not on the gauge across replicas.** `scheduler_consecutive_failures` is per process: a `resume` from the CLI resets only that process's series. Use `listSchedules()` (or the HTTP API) for alerts on consecutive failures.
- **Do not put error text into alert keys.** `ScheduleRunFailed.Error` holds the message and stack; group alerts by `Schedule` and the error name, or by the error group, to avoid one alert per unique message.
- **A listener must settle.** Listeners are called one after another; one that never settles holds back the ones after it.
- **`error.data` is shared** between listeners and the queue events. Copy it before you change or redact it.

## See also

- [Error groups and health](../../../packages/scheduler/README.md#error-groups-and-health)
- [Signals](../../../packages/scheduler/README.md#signals)
- [Lifecycle listeners](../README.md#lifecycle-listeners)
- [Inspect, cancel, retry and pause runs](05-operate-runs.md)
