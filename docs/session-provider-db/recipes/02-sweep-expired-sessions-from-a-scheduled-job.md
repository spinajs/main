# Sweep expired sessions from one scheduled job

`DbSessionStore` starts a sweep timer in every instance, so ten replicas run ten sweeps of one table. Turn the timer off in a small subclass and run `cleanupExpired()` from a `@spinajs/scheduler` job instead: one sweep per occurrence, at the hour you pick, with a stored run that tells you how many rows it removed.

## When to use

- Many replicas share the session table and each one's sweep adds load for nothing.
- Deletes on `user_sessions` should run at a quiet hour, not every 10 minutes.
- You want to see when the sweep ran, how long it took and why it failed.

## What you need

- Packages: `@spinajs/session-provider-db` set up as in [Keep sessions in your SQL database](01-keep-sessions-in-a-sql-database.md), and `@spinajs/scheduler` with its migrations applied.
- A schedules folder in `system.dirs.schedules` and `Scheduler` resolved at boot. See [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md).

## Steps

1. Subclass `DbSessionStore` and override `resolve()` without calling `super.resolve()`: the base `resolve()` is what starts the timer. Every storage method stays as shipped.
2. Write the job. It injects the subclass by its own type and runs `cleanupExpired()` as one step; the return value becomes the run's result.

```ts sample
import { SessionProvider } from '@spinajs/authn-session';
import { Autoinject, Injectable } from '@spinajs/di';
import { RunContext, Schedule, ScheduledTask } from '@spinajs/scheduler';
import { DbSessionStore } from '@spinajs/session-provider-db';

@Injectable(SessionProvider)
export class ScheduledSweepSessionStore extends DbSessionStore {
  // The base resolve() starts the per-instance sweep timer; SessionSweep runs the sweep instead.
  public async resolve(): Promise<void> {}
}

@Schedule('session-sweep', {
  cron: '30 3 * * *',
  timezone: 'Europe/Warsaw',
  overlap: 'skip',
  retry: { attempts: 3 },
})
export class SessionSweep extends ScheduledTask {
  @Autoinject(ScheduledSweepSessionStore)
  protected Store: ScheduledSweepSessionStore;

  public async execute(ctx: RunContext) {
    const removed = await ctx.step('delete expired sessions', () => this.Store.cleanupExpired());
    return { removed };
  }
}
```

3. Put the file in your schedules folder **and** import it from the entry module. The scheduler imports the folder only when `Scheduler` resolves; the store class must be registered before the session issuer is built.
4. Name the subclass as the store:

```ts sample
const config = {
  authn: {
    session: {
      service: 'ScheduledSweepSessionStore',
    },
  },
};

export default config;
```

5. Check the runs from any machine that reaches the database:

```bash
npx spinajs scheduler:runs session-sweep --limit 5
```

## How it works

- `authn.session.service` makes the session issuer build `ScheduledSweepSessionStore`. The container calls its `resolve()`, which now starts nothing; `DbSessionStore` stays registered and unused.
- Each occurrence is claimed by one replica, which runs `cleanupExpired()`. It deletes rows whose `Expiration` has passed, then `pending` rows without an expiration, `authn.session.db.cleanupBatch` rows per `DELETE`, and returns the count.
- Rows that expire between two runs stay in the table, but `restore()`, `list()` and `touch()` already treat them as absent. Only disk space waits for the sweep.

See [Expired-session sweep](../01-db-session-store.md#expired-session-sweep-cleanupexpired) and [Extending the session store](../03-extending-the-session-store.md#session-store-subclass-dbsessionstore).

## Variations

- **No scheduler.** Call `cleanupExpired()` from a cron script or a maintenance command; [Purge expired sessions from a nightly maintenance job](../01-db-session-store.md#purge-expired-sessions-from-a-nightly-maintenance-job) shows it. Resolve the subclass there too, never `DbSessionStore`.
- **Keep expired sessions for an audit window.** Override `cleanupExpired()` to delete only rows past a retention period; see the `AuditRetentionSessionStore` example in [Extending the session store](../03-extending-the-session-store.md#session-store-subclass-dbsessionstore).
- **Change the time per environment.** A `scheduler.schedules` entry named `session-sweep` overrides the decorator's timing, so staging can sweep hourly without a code change.

## Pitfalls

- **`DI.resolve(DbSessionStore)` or `@Autoinject(DbSessionStore)`.** That builds the base class, a second store with its own timer. Inject the subclass by its own type.
- **The subclass is only in the schedules folder.** The issuer is built before the scheduler imports that folder, so `authn.session.service` names a class not registered yet and the boot fails with `ServiceNotFound`.
- **A missing `@Injectable(SessionProvider)`.** Without it the subclass is not a candidate for `authn.session.service`.
- **Turning the timer off without a job.** Nothing deletes expired rows any more and the table grows; sessions stay safe, since expired rows read as absent.

## See also

- [Database session store](../01-db-session-store.md)
- [Extending the session store](../03-extending-the-session-store.md)
- [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md)
- [Retry a failed job and resume where it stopped](../../scheduler/recipes/02-retry-and-resume.md)
