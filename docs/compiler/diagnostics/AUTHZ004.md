# AUTHZ004

**Queue handler without access or reason.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A queue handler of the app that declares neither `@Job({ access })` nor `@SystemTask(reason)`. `runAs: 'system'` alone does not count, and neither does `access: 'none'` without a literal `reason`, or on a `runAs: 'system'` job. An event handler is reported too: put `@SystemTask(reason)` on the event class, and wrap the handler's work in `authz().runAs(SYSTEM, '<reason>', fn)`, since an event handler always runs as `UNATTENDED`.

## Why it matters

A job without `runAs` runs as `UNATTENDED`: every check denies it, and a query on a scoped model throws. A `runAs: 'system'` job without `access` and without `@SystemTask(reason)` is refused (`system_task_missing`) and marked `dead` without a retry, unless `authz.queue.systemTask` is `'warn'`. See [Job authorization](../../authz-queue/01-job-authorization.md).

## Example

```ts sample
// src/jobs/reminders.ts
import { Job, QueueJob } from '@spinajs/queue';

@Job()
export class SendReminders extends QueueJob {
  public async execute(): Promise<void> {}
}
```

## Fix

A job that works on every tenant runs as `SYSTEM` and says why:

```ts sample
// src/jobs/reminders.ts
import { Job, QueueJob, SystemTask } from '@spinajs/queue';

@Job({ runAs: 'system' })
@SystemTask('sends the payment reminders of every tenant')
export class SendReminders extends QueueJob {
  public async execute(): Promise<void> {}
}
```

`@SystemTask` alone clears this warning but changes nothing at run time: without `runAs: 'system'` the job still runs as `UNATTENDED`, and every check denies it.

A job that acts for the user who queued it takes `@Job({ runAs: 'initiator', access: '<permission>' })` instead: the permission is checked as that user before the job runs.

A job that needs no permission says why: `@Job({ runAs: 'initiator', access: 'none', reason: 'a guarded file system checks the user when an attachment is read' })`. Nothing is checked before such a job.

## Output

A `runAs: 'system'` job's message adds `It runs as SYSTEM: runAs: 'system' needs @SystemTask(reason) as well.`; an event handler's says `... is a queue handler with no @SystemTask(reason) on its event class.`

```text
warning AUTHZ004 src/jobs/reminders.ts:3:1  job:SendReminders is a queue handler with no @Job({ access }) and no @SystemTask(reason).
```

## Related

- [Job authorization](../../authz-queue/01-job-authorization.md).
- [AUTHZ009](AUTHZ009.md): a schedule, CLI command or system job with no reason.
- [All diagnostic codes](README.md).
