# Sweep expired sessions from one scheduled job

`DbSessionStore` starts a sweep timer in every instance, so ten replicas run ten sweeps of one table. Turn the timer off with `cleanupInterval: 0` and import the task the package ships for `@spinajs/scheduler` instead: one sweep per occurrence, at the time you pick, with a stored run that tells you how many rows it removed.

## When to use

- Many replicas share the session table and each one's sweep adds load for nothing.
- Deletes on `user_sessions` should run at a quiet hour, not every 10 minutes.
- You want to see when the sweep ran, how long it took and why it failed.

## What you need

- Packages: `@spinajs/session-provider-db` set up as in [Keep sessions in your SQL database](01-keep-sessions-in-a-sql-database.md), and `@spinajs/scheduler` with its migrations applied.
- `Scheduler` resolved at boot in at least one process. See [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md).

## Steps

1. Import the subpath in the entry module of every process that resolves `Scheduler`. It declares the schedule `authn.session.db.sweep`; in code, that name is the constant `SESSION_SWEEP_SCHEDULE` of the subpath:

```ts
import '@spinajs/session-provider-db';
import '@spinajs/session-provider-db/scheduler';
```

2. Turn the timer off. The schedule runs every 10 minutes; a `scheduler.schedules` entry with its name changes that, here to 03:30 every night:

```ts sample
const config = {
  authn: {
    session: {
      service: 'DbSessionStore',
      db: { cleanupInterval: 0 },
    },
  },
  scheduler: {
    schedules: [{ name: 'authn.session.db.sweep', cron: '30 3 * * *', timezone: 'Europe/Warsaw', retry: { attempts: 3 } }],
  },
};

export default config;
```

3. Check the runs from any machine that reaches the database:

```bash
npx spinajs scheduler:runs authn.session.db.sweep --limit 5
```

## How it works

- `cleanupInterval: 0` makes `DbSessionStore` start no timer. Everything else of the store stays the same.
- Each occurrence is claimed by one replica. `SessionSweepTask` calls `cleanupExpired()` of the store that `authn.session.service` names, so it also runs the sweep of your own subclass of `DbSessionStore`. It deletes rows whose `Expiration` has passed, then `pending` rows without an expiration, `authn.session.db.cleanupBatch` rows per `DELETE`.
- The result of the run is `{ removed }`, the number of deleted rows.
- Rows that expire between two runs stay in the table, but `restore()`, `list()` and `touch()` already treat them as absent. Only disk space waits for the sweep.

See [Expired-session sweep](../01-db-session-store.md#expired-session-sweep-cleanupexpired).

## Variations

- **No scheduler.** Set `cleanupInterval` to `0` and call `cleanupExpired()` from a cron script or a maintenance command; [Purge expired sessions from a nightly maintenance job](../01-db-session-store.md#purge-expired-sessions-from-a-nightly-maintenance-job) shows it.
- **Keep expired sessions for an audit window.** Override `cleanupExpired()` to delete only rows past a retention period; see the `AuditRetentionSessionStore` example in [Extending the session store](../03-extending-the-session-store.md#session-store-subclass-dbsessionstore). The task runs the override.
- **A sweep per environment.** Put another timing for `authn.session.db.sweep` in the configuration of that environment.

## Pitfalls

- **Turning the timer off without a job.** Nothing deletes expired rows any more and the table grows; sessions stay safe, since expired rows read as absent.
- **Importing the subpath and keeping the timer.** Both sweep. It does no harm, but the timers do the work you wanted to avoid.
- **Another store in `authn.session.service`.** Every run then fails with `InvalidConfiguration`, which names the configured class. Drop the import.

## See also

- [Database session store](../01-db-session-store.md)
- [Extending the session store](../03-extending-the-session-store.md)
- [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md)
- [Retry a failed job and resume where it stopped](../../scheduler/recipes/02-retry-and-resume.md)
