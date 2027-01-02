# The `require-handler-access` rule

`@spinajs/authz/require-handler-access` reports a queue job that declares neither the permissions its principal must hold (`@Job({ access })`) nor why it needs none (`access: 'none'` with a `reason`, or `@SystemTask(reason)`). Rule type: `suggestion`. It reads the syntax tree only, so it needs no type information. `configs.recommended` sets it to `warn`. It is the edit-time twin of the job part of `spinajs doctor` AUTHZ004 ([AUTHZ004](../compiler/diagnostics/AUTHZ004.md)). Set it to `error` yourself when every job of the app declares its access:

```js
rules: { '@spinajs/authz/require-handler-access': 'error' }
```

**Why it matters.** A job runs later, often as a principal other than the user who emitted it. Without `access`, `@spinajs/authz-queue` has nothing to check before `execute()`, and a job without `runAs` runs as `UNATTENDED`, which every check denies. A `runAs: 'system'` job with neither `access` nor `@SystemTask(reason)` is refused (`system_task_missing`) and marked `dead`, unless `authz.queue.systemTask` is `'warn'` ([Job authorization](../authz-queue/01-job-authorization.md)). The rule reports both in the editor.

## How it works

The rule visits every class (`ClassDeclaration`, `ClassExpression`).

1. **Job.** The class has a decorator named `Job` or extends `QueueJob` directly (`extends QueueJob` or `extends ns.QueueJob`). An `abstract` class is skipped.
2. **`@SystemTask(reason)`** on the class ends the check.
3. **`@Job({ access })`.** When the first argument of `@Job` is an object literal with an `access` property, the check ends. Its value is not checked, with one exception: `access: 'none'` needs a `reason` next to it, and does not count on a `runAs: 'system'` job.
4. **Report.** Otherwise the class is reported: `undeclaredSystemJob` when that literal has `runAs: 'system'`, else `undeclaredJob`.

## Configuration

The rule has no options.

## Messages

| Message id | Reported on | Text | Fix |
| --- | --- | --- | --- |
| `undeclaredJob` | The class name | `{{job}} is a queue job with no @Job({ access }) and no @SystemTask(reason).` | Add `access` (and `resource`) to `@Job`; `access: 'none'` with a `reason` when the job needs no permission; or `@SystemTask(reason)` |
| `undeclaredSystemJob` | The class name | `{{job}} runs as SYSTEM with no access: runAs: 'system' needs @SystemTask(reason).` | Add `@SystemTask(reason)` |

## Important behaviour

- **Only an object literal is read.** `@Job(options)` with a variable is reported even when the variable holds `access`; write the options inline.
- **`runAs: 'system'` alone does not count.** It says how the job runs, not why that is safe.
- **A system job that has `access` passes without a reason.** `spinajs doctor` warns about it with [AUTHZ009](../compiler/diagnostics/AUTHZ009.md).
- **`@SystemTask(reason)` alone silences the rule but changes no principal.** Without `runAs: 'system'` the job still runs as `UNATTENDED`.
- **Only direct subclasses of `QueueJob` are found without `@Job`.** `class Export extends MyBaseJob {}` with no `@Job` is not checked; `spinajs doctor` follows inheritance.
- **`QueueEvent` classes are not jobs** and are not checked. `spinajs doctor` (AUTHZ004) reports an event handler whose event class has no `@SystemTask(reason)`.
- **Decorators are matched by name**, as in the other rules.

## Examples

| Code | Result |
| --- | --- |
| `@Job({ runAs: 'initiator', access: 'invoice:send' }) class SendInvoice extends QueueJob {}` | Not reported. |
| `@Job({ runAs: 'system' }) @SystemTask('nightly purge') class Purge extends QueueJob {}` | Not reported. |
| `@Job({ runAs: 'initiator', access: 'none', reason: 'attachments are checked when read' }) class Mail extends QueueJob {}` | Not reported. |
| `@Job({ access: 'none' }) class Mail extends QueueJob {}` | Reported: `undeclaredJob`, the reason is missing. |
| `abstract class BaseJob extends QueueJob {}` | Not reported: abstract. |
| `@Job() class Plain extends QueueJob {}` | Reported: `undeclaredJob`. |
| `class Bare extends QueueJob {}` | Reported: `undeclaredJob`. |
| `@Job({ runAs: 'system' }) class Sweep extends QueueJob {}` | Reported: `undeclaredSystemJob`. |

Two jobs that pass: one checked against the user who emitted it, one that runs as `SYSTEM` with its reason.

```ts sample
import '@spinajs/authz-queue';
import { Job, QueueJob, SystemTask } from '@spinajs/queue';

@Job({ runAs: 'initiator', access: 'invoice:export', resource: (job: ExportInvoices) => ({ type: 'customer', id: job.CustomerId }) })
export class ExportInvoices extends QueueJob {
  public CustomerId!: string;

  public async execute() {
    return { file: `exports/invoices-${this.CustomerId}.csv` };
  }
}

@SystemTask('deletes expired sessions of every user')
@Job({ runAs: 'system' })
export class PurgeSessions extends QueueJob {
  public async execute() {
    return { purged: true };
  }
}
```

## Related

- [Job authorization](../authz-queue/01-job-authorization.md): what `access`, `resource` and `runAs` do at run time.
- [Fix what the authz rules report](recipes/02-fix-what-the-rules-report.md): the fix for each finding.
- [Flat config setup](01-flat-config-setup.md): raise the rule to `error`.
