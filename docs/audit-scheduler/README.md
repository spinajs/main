# `@spinajs/audit-scheduler`

Records what operators do to the scheduler, and how its runs end, in the audit trail (`@spinajs/audit`). `@spinajs/scheduler` imports no audit package: it exposes the ports `SchedulerActionHook` and `SchedulerLifecycleListener`, and this package plugs a recorder into each. It is the only package that depends on both.

## Quick start

```ts
import '@spinajs/audit-orm';        // the table store of the trail
import '@spinajs/audit-scheduler';  // records scheduler operator actions and run outcomes
```

```ts
// config/audit.ts
export default {
  audit: {
    trails: {
      // its table `audit_scheduler` needs a migration: a subclass of AuditTrailTableMigration
      scheduler: { retentionDays: 730, integrity: 'sealed' },
    },
    scheduler: {
      trail: 'scheduler',
      // optional, shown with their defaults:
      // actions: ['run', 'cancel', 'retry', 'retry-failed', 'pause', 'resume', 'error-status', 'prune'],
      // runs: { events: ['finished', 'paused'], schedules: ['*'], exclude: ['audit.*'] },
    },
  },
};
```

```ts
import { audit } from '@spinajs/audit';

// everything that happened to one schedule, newest first
await audit().trail('scheduler').of({ type: 'schedule', id: 'close-day' }, { order: 'desc', limit: 50 });
// everything one person did
await audit().trail('scheduler').byActor('user:7', { actions: ['scheduler.action.pause', 'scheduler.action.run'] });
```

The import registers `SchedulerAuditActionHook` and `SchedulerAuditRunRecorder`. Without it nothing changes: the scheduler still writes its `scheduler audit: <action> by <kind>:<id>` log line, and nothing reaches the trail.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `audit.scheduler.trail` | `'default'` | The trail the events are recorded in (`audit.trails.<name>`). |
| `audit.scheduler.actions` | every action | The operator actions that are recorded; an empty list records none. |
| `audit.scheduler.runs.events` | `['finished', 'paused']` | The run events that are recorded: `started`, `retrying`, `finished`, `paused`. |
| `audit.scheduler.runs.schedules` | `['*']` | The schedules whose runs are recorded: names or prefixes ending in `*`. |
| `audit.scheduler.runs.exclude` | `['audit.*']` | The schedules whose runs are never recorded; it wins over `schedules`. |
| `audit.scheduler.runs.statuses` | every status | The end statuses a `finished` event is recorded for. |

The section is read on every action and every run event, so a changed configuration applies to the next one. An unknown key, action, event or status fails the boot.

## Pages

| Page | What it covers |
| --- | --- |
| [Operator actions](01-operator-actions.md) | What is recorded, the event, the actor, outcomes, reject trails, masking, limits. |
| [Run outcomes](02-run-outcomes.md) | Which run events are recorded, the event, the actor, the error, configuration, failures, limits. |
| [Recipes](recipes/README.md) | Step-by-step guides: record operator actions, keep a history of run outcomes. |

## Not this package

`@spinajs/audit-orm/scheduler` is something else: the audit package's own maintenance tasks (`audit.retention`, `audit.ship`, `audit.seal`) that run on the scheduler.

## Related

- [`@spinajs/audit`](../audit/README.md): trails, write modes, masking, reading the trail.
- [`@spinajs/scheduler`](../scheduler/README.md): the service, its action hooks, the action records and the lifecycle listeners.
