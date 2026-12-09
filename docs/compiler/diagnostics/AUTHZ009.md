# AUTHZ009

**System entry point without a reason.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A schedule, CLI command or `runAs: 'system'` job of the app with no `@SystemTask(reason)` saying why it runs as `SYSTEM`. A system job without `access` is [AUTHZ004](AUTHZ004.md) instead.

## Why it matters

Such an entry point runs with every check allowed. `@SystemTask(reason)` records why on the entry point in the manifest, so a reviewer sees which code runs unchecked and for what. `@SystemTask` comes from `@spinajs/util` and is re-exported by `@spinajs/queue`, `@spinajs/cli` and `@spinajs/scheduler`. See [Job authorization](../../authz-queue/01-job-authorization.md).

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

## Output

```text
warning AUTHZ009 src/schedules/cleanup.ts:3:1  schedule nightly-cleanup runs as SYSTEM with no @SystemTask(reason) saying why.
```

## Related

- [AUTHZ004](AUTHZ004.md): a queue handler without access or reason.
- [AUTHZ006](AUTHZ006.md): `runAs(SYSTEM)` without a literal reason.
- [All diagnostic codes](README.md).
