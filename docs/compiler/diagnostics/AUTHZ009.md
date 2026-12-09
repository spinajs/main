# AUTHZ009

**System entry point without a reason.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A schedule, CLI command or `runAs: 'system'` job of the app with no `@SystemTask(reason)` saying why it runs as `SYSTEM`. A system job without `access` is [AUTHZ004](AUTHZ004.md) instead.

## Why it matters

A `runAs: 'system'` job runs as `SYSTEM`, with every check allowed. A schedule or CLI command has no principal: it runs as `UNATTENDED`, every check denies it, and the work that needs every row runs inside `authz().runAs(SYSTEM, '<reason>', fn)`. `@SystemTask(reason)` changes neither; it records on the entry point why the class runs as `SYSTEM` (or calls `runAs(SYSTEM)`), so a reviewer sees which code runs unchecked and for what. `@SystemTask` comes from `@spinajs/util` and is re-exported by `@spinajs/queue`, `@spinajs/cli` and `@spinajs/scheduler`. See [Job authorization](../../authz-queue/01-job-authorization.md).

## Example

```ts sample
// src/schedules/cleanup.ts
import { Schedule, ScheduledTask } from '@spinajs/scheduler';

@Schedule('nightly-cleanup', { cron: '0 3 * * *' })
export class NightlyCleanup extends ScheduledTask {
  public async execute(): Promise<void> {}
}
```

## Fix

```ts sample
// src/schedules/cleanup.ts
import { Schedule, ScheduledTask, SystemTask } from '@spinajs/scheduler';

@Schedule('nightly-cleanup', { cron: '0 3 * * *' })
@SystemTask('removes expired sessions of every tenant')
export class NightlyCleanup extends ScheduledTask {
  public async execute(): Promise<void> {}
}
```

`@SystemTask` records the reason only. Wrap the body's work in `authz().runAs(SYSTEM, '<reason>', async () => ...)` when it reads or writes scoped models.

## Output

```text
warning AUTHZ009 src/schedules/cleanup.ts:3:1  schedule nightly-cleanup runs as SYSTEM with no @SystemTask(reason) saying why.
```

## Related

- [AUTHZ004](AUTHZ004.md): a queue handler without access or reason.
- [AUTHZ006](AUTHZ006.md): `runAs(SYSTEM)` without a literal reason.
- [All diagnostic codes](README.md).
