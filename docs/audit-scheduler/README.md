# `@spinajs/audit-scheduler`

Records what operators do to the scheduler in the audit trail (`@spinajs/audit`). `@spinajs/scheduler` imports no audit package: it exposes the port `SchedulerActionHook`, and this package plugs a recorder into it. It is the only package that depends on both.

## Quick start

```ts
import '@spinajs/audit-orm';        // the table store of the trail
import '@spinajs/audit-scheduler';  // records scheduler operator actions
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
      // optional, shown with its default:
      // actions: ['run', 'cancel', 'retry', 'retry-failed', 'pause', 'resume', 'error-status', 'prune'],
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

The import registers `SchedulerAuditActionHook`. Without it nothing changes: the scheduler still writes its `scheduler audit: <action> by <kind>:<id>` log line, and nothing reaches the trail.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `audit.scheduler.trail` | `'default'` | The trail the events are recorded in (`audit.trails.<name>`). |
| `audit.scheduler.actions` | every action | The operator actions that are recorded; an empty list records none. |

Both are read on every action, so a changed configuration applies to the next one. An unknown key or action name fails the boot.

## Pages

| Page | What it covers |
| --- | --- |
| [Operator actions](01-operator-actions.md) | What is recorded, the event, the actor, outcomes, reject trails, masking, limits. |

## Not this package

`@spinajs/audit-orm/scheduler` is something else: the audit package's own maintenance tasks (`audit.retention`, `audit.ship`, `audit.seal`) that run on the scheduler.

## Related

- [`@spinajs/audit`](../audit/README.md): trails, write modes, masking, reading the trail.
- [`@spinajs/scheduler`](../scheduler/README.md): the service, its action hooks and the action records.
