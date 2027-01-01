# Sweep expired sessions from one scheduled job

`DbSessionStore` starts a sweep timer in every instance, so ten replicas run ten sweeps of one table. Turn the timer off with `cleanupInterval: 0` and run `cleanupExpired()` from a `@spinajs/scheduler` job instead: one sweep per occurrence, at the hour you pick, with a stored run that tells you how many rows it removed.

## When to use

- Many replicas share the session table and each one's sweep adds load for nothing.
- Deletes on `user_sessions` should run at a quiet hour, not every 10 minutes.
- You want to see when the sweep ran, how long it took and why it failed.

## What you need

- Packages: `@spinajs/session-provider-db` set up as in [Keep sessions in your SQL database](01-keep-sessions-in-a-sql-database.md), and `@spinajs/scheduler` with its migrations applied.
- A schedules folder in `system.dirs.schedules` and `Scheduler` resolved at boot. See [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md).

## Steps

1. Turn the timer off:

```ts sample
const config = {
  authn: {
    session: {
      service: 'DbSessionStore',
      db: { cleanupInterval: 0 },
    },
  },
};

export default config;
```

2. Write the job in your schedules folder. It runs `cleanupExpired()` as one step; the return value becomes the run's result.

```ts sample
import { Autoinject } from '@spinajs/di';
import { RunContext, Schedule, ScheduledTask } from '@spinajs/scheduler';
import { DbSessionStore } from '@spinajs/session-provider-db';

@Schedule('session-sweep', {
  cron: '30 3 * * *',
  timezone: 'Europe/Warsaw',
  overlap: 'skip',
  retry: { attempts: 3 },
})
export class SessionSweep extends ScheduledTask {
  @Autoinject(DbSessionStore)
  protected Store: DbSessionStore;

  public async execute(ctx: RunContext) {
    const removed = await ctx.step('delete expired sessions', () => this.Store.cleanupExpired());
    return { removed };
  }
}
```

3. Check the runs from any machine that reaches the database:

```bash
npx spinajs scheduler:runs session-sweep --limit 5
```

## How it works

- `cleanupInterval: 0` makes `DbSessionStore` start no timer. Everything else of the store stays the same.
- Each occurrence is claimed by one replica, which runs `cleanupExpired()`. It deletes rows whose `Expiration` has passed, then `pending` rows without an expiration, `authn.session.db.cleanupBatch` rows per `DELETE`, and returns the count.
- Rows that expire between two runs stay in the table, but `restore()`, `list()` and `touch()` already treat them as absent. Only disk space waits for the sweep.

See [Expired-session sweep](../01-db-session-store.md#expired-session-sweep-cleanupexpired).

## Variations

- **No scheduler.** Set `cleanupInterval` to `0` and call `cleanupExpired()` from a cron script or a maintenance command; [Purge expired sessions from a nightly maintenance job](../01-db-session-store.md#purge-expired-sessions-from-a-nightly-maintenance-job) shows it.
- **Your own subclass of the store.** Inject the class that `authn.session.service` names, not `DbSessionStore`: only then does the job run your override of `cleanupExpired()`. To keep expired sessions for an audit window, see the `AuditRetentionSessionStore` example in [Extending the session store](../03-extending-the-session-store.md#session-store-subclass-dbsessionstore).
- **Change the time per environment.** A `scheduler.schedules` entry named `session-sweep` overrides the decorator's timing, so staging can sweep hourly without a code change.

## Pitfalls

- **Turning the timer off without a job.** Nothing deletes expired rows any more and the table grows; sessions stay safe, since expired rows read as absent.

## See also

- [Database session store](../01-db-session-store.md)
- [Extending the session store](../03-extending-the-session-store.md)
- [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md)
- [Retry a failed job and resume where it stopped](../../scheduler/recipes/02-retry-and-resume.md)
