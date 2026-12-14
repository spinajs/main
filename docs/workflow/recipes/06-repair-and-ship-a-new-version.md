# Repair failed instances and ship a changed workflow

A bug in the welcome mail step failed forty onboarding instances, and the fix also adds a new step. Find the failed instances and the step each one failed on, deploy the fix, and resume them with `retry()`. Ship the new step as version 2 of the workflow, so instances that are still running keep the code they started with.

## When to use

- Instances ended `failed` on a bug or an outage, and should resume from the failed step instead of starting over.
- The workflow code must change while instances are sleeping or waiting.
- An instance is stuck waiting for something that will never come and must be stopped.

## What you need

- Packages: `@spinajs/workflow`; for an admin UI over HTTP, `@spinajs/workflow-http`
- A running worker: [Run a multi-step process that survives restarts](01-run-a-process-that-survives-restarts.md)

## Steps

1. Find the failed instances and the step each one failed on. `list()` pages by id; `details()` adds the journal rows and pending signals.

```ts sample
import { DI } from '@spinajs/di';
import { WorkflowService } from '@spinajs/workflow';

interface FailedInstance {
  id: string;
  reason: string | null;
  step: string | undefined;
  error: string | undefined;
}

export async function failedOnboardings(): Promise<FailedInstance[]> {
  const workflows = await DI.resolve(WorkflowService);
  const found: FailedInstance[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await workflows.list({ workflow: 'customer-onboarding', status: ['failed'], limit: 100, after });
    for (const view of page) {
      const detail = await workflows.details(view.id);
      const failedStep = detail?.steps.find((s) => s.status === 'failed');
      found.push({ id: view.id, reason: view.reason, step: failedStep?.key, error: failedStep?.error?.message });
    }
    if (page.length < 100) return found;
    after = page[page.length - 1].id;
  }
}
```

2. Decide where the fix goes:
   - It changes only code **inside** step bodies, or code between steps that makes no durable call: deploy it in the same version.
   - It adds, removes, renames or reorders durable calls (`step`, `sleep`, `waitForEvent`, `emit`, markers): add a new version. Keep the old class registered until its instances have ended.

```ts sample
import { Workflow, WorkflowDefinition, type WorkflowContext } from '@spinajs/workflow';

interface Signup {
  customerId: number;
  email: string;
}

async function sendMail(to: string, template: string, idempotencyKey: string): Promise<void> {
  void [to, template, idempotencyKey];
}
async function verifyAddress(email: string): Promise<boolean> {
  return email.includes('@');
}

@Workflow('customer-onboarding')
export class CustomerOnboardingV1 extends WorkflowDefinition<Signup, void> {
  public async run(ctx: WorkflowContext<Signup>): Promise<void> {
    await ctx.step('send-welcome', () => sendMail(ctx.input.email, 'welcome', `${ctx.instanceId}:welcome`));
    await ctx.sleep('3d', 'before-follow-up');
    await ctx.step('send-follow-up', () => sendMail(ctx.input.email, 'tips', `${ctx.instanceId}:follow-up`));
  }
}

@Workflow('customer-onboarding', { version: 2 })
export class CustomerOnboardingV2 extends WorkflowDefinition<Signup, void> {
  public async run(ctx: WorkflowContext<Signup>): Promise<void> {
    const valid = await ctx.step('verify-address', () => verifyAddress(ctx.input.email));
    if (!valid) ctx.fail('invalid address', { email: ctx.input.email });
    await ctx.step('send-welcome', () => sendMail(ctx.input.email, 'welcome', `${ctx.instanceId}:welcome`));
    await ctx.sleep('3d', 'before-follow-up');
    await ctx.step('send-follow-up', () => sendMail(ctx.input.email, 'tips', `${ctx.instanceId}:follow-up`));
  }
}
```

3. After the deploy, resume the failed instances. `retry()` refuses an instance it cannot resume with `WorkflowNotRetryable`.

```ts sample
import { DI } from '@spinajs/di';
import { WorkflowNotRetryable, WorkflowService } from '@spinajs/workflow';

export async function retryAll(ids: string[]): Promise<{ resumed: string[]; refused: string[] }> {
  const workflows = await DI.resolve(WorkflowService);
  const resumed: string[] = [];
  const refused: string[] = [];
  for (const id of ids) {
    try {
      await workflows.retry(id);
      resumed.push(id);
    } catch (err) {
      if (!(err instanceof WorkflowNotRetryable)) throw err;
      refused.push(id);
    }
  }
  return { resumed, refused };
}
```

4. Stop an instance that should not go on, and check that no unfinished instance runs on a version you removed.

```ts sample
import { DI } from '@spinajs/di';
import { WorkflowService } from '@spinajs/workflow';

export async function closeAccount(customerId: number): Promise<void> {
  const workflows = await DI.resolve(WorkflowService);
  await workflows.cancel(`onboarding:${customerId}`, 'account closed');
}

export async function strandedVersions(): Promise<string[]> {
  const workflows = await DI.resolve(WorkflowService);
  const { missingVersions } = await workflows.health();
  return missingVersions.map((m) => `${m.workflow} v${m.version}: ${m.instances} unfinished`);
}
```

## How it works

1. An instance stays on the version it started with. `start()` picks the highest registered version unless `{ version }` is given, so new signups run version 2 while sleeping version 1 instances wake into `CustomerOnboardingV1`.
2. `retry()` sets a `failed` instance back to `running` and gives its failed step a fresh attempt budget. The next activation replays the finished steps from the journal and runs the failed one again, under the code now deployed. An instance that failed with `compensation-failed` resumes its compensation pass instead.
3. `retry()` refuses an instance that is not `failed`, one that failed because it passed its `timeout` (it would fail again at once), and one that changed while it was being retried.
4. `cancel()` marks a `running`, `sleeping` or `waiting` instance and makes it due at once. Its next activation ends it `cancelled` with your reason (at most 64 characters kept). A compensating or ended instance is left alone.
5. `health()` lists the `workflow` and `version` pairs that unfinished instances use and no registered class declares. The engine skips those instances and logs a warning once per `workflow.leaseTtl`.

See [Versioning](../04-versioning.md) and [Operating instances](../05-operations.md#operating-instances).

## Variations

- **From an admin UI.** `@spinajs/workflow-http` serves `GET /workflow/instances`, `GET /workflow/instances/:id`, `POST .../cancel` and `POST .../retry`, behind the `workflow:read` and `workflow:manage` permissions ([workflow-http](../../workflow-http/README.md)).
- **Pin a version at start.** `start('customer-onboarding', input, { version: 1 })` starts on version 1, for example to finish a migration batch on the old flow.
- **Catch breaking changes before the deploy.** `manifest:diff` reports a removed version and a removed signal as breaking; doctor `WF001` reports two classes with one name and version ([Versioning](../04-versioning.md)).

## Pitfalls

- **Changing durable calls in the same version.** Running instances fail with `NonDeterminismError` (reason `non-determinism`), and such instances are not compensated. A `retry()` under the same code fails them again.
- **Removing the old class too early.** Its unfinished instances stay untouched until a class of that version is registered again. Check `health()` before you delete it.
- **Retrying without a fix.** The failed step runs under its retry policy again and fails the same way. Deploy first, then retry.
- **Tenant instances.** Under the default `NoWorkflowTenancy`, `retry()` and `cancel()` refuse an instance that belongs to a tenant; import `@spinajs/tenancy/workflow` ([Workflow instances in a tenant](../../tenancy/10-workflow.md)).

## See also

- [Versioning](../04-versioning.md)
- [Operations](../05-operations.md)
- [workflow-http](../../workflow-http/README.md)
- [Undo finished steps when a later step fails](03-undo-finished-steps.md)
