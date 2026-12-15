# Run a multi-step process that survives restarts

Customer onboarding creates a CRM contact, sends a welcome mail, waits three days and sends a follow-up. A process restart, a deploy or a crash in the middle must not lose the customer or mail them twice. Write it as a `@Workflow` class whose `run(ctx)` is plain async code: each `ctx.step` and `ctx.sleep` is journaled in the application's own database, and the engine replays `run` to continue where it stopped.

## When to use

- A process makes several calls to other systems, and each finished call must not run again after a crash.
- A process waits hours or days between steps, longer than any process lives.
- The app runs on several replicas, and each process must run on one of them at a time.

## What you need

- Packages: `@spinajs/workflow`, an ORM driver (`@spinajs/orm-postgres`, `@spinajs/orm-mysql` or `@spinajs/orm-sqlite`)
- The workflow migrations applied to the connection `db.Aliases.workflow` names (default `default`): `npx spinajs migrate-up` creates `__workflow`, `__workflow_step` and `__workflow_event`
- See [Steps and replay](../01-steps-and-replay.md) and [Operations](../05-operations.md)

## Steps

1. Write the workflow. Extend `WorkflowDefinition<Input, Result>`, implement `run(ctx)` and name it with `@Workflow(name, options)`. Put every call with a side effect in `ctx.step`; use `ctx.sleep` for waits. Throw `NonRetryableError` for a failure that a retry cannot fix.

```ts sample
import { NonRetryableError } from '@spinajs/durable';
import { Workflow, WorkflowDefinition, type WorkflowContext } from '@spinajs/workflow';

interface Signup {
  customerId: number;
  email: string;
  plan: 'free' | 'pro';
}

async function createCrmContact(email: string, signal: AbortSignal): Promise<string> {
  if (!email.includes('@')) throw new NonRetryableError(`the CRM refuses '${email}'`);
  if (signal.aborted) throw new Error('aborted');
  return `crm-${email}`;
}

async function sendMail(to: string, template: string, idempotencyKey: string): Promise<void> {
  void [to, template, idempotencyKey];
}

@Workflow('customer-onboarding', {
  timeout: '30d',
  retry: { attempts: 5, backoff: 'exponential', delay: '2s', maxDelay: '10m' },
})
export class CustomerOnboarding extends WorkflowDefinition<Signup, { crmId: string }> {
  public async run(ctx: WorkflowContext<Signup>): Promise<{ crmId: string }> {
    const crmId = await ctx.step('create-crm-contact', ({ signal }) => createCrmContact(ctx.input.email, signal));

    // The mail provider drops a second request with the same key, so a repeated attempt sends one mail.
    await ctx.step('send-welcome', () => sendMail(ctx.input.email, 'welcome', `${ctx.instanceId}:welcome`), {
      retry: { attempts: 10, backoff: 'fixed', delay: '30s' },
    });

    await ctx.sleep('3d', 'before-follow-up');

    const template = ctx.input.plan === 'free' ? 'upgrade-offer' : 'pro-tips';
    await ctx.step('send-follow-up', () => sendMail(ctx.input.email, template, `${ctx.instanceId}:follow-up`));

    return { crmId };
  }
}
```

2. List the folder of your compiled workflow files in `system.dirs.workflows`. `WorkflowRegistry` imports every file in it, so the decorators run. The shipped list is empty; your entry is appended to it.

```ts sample
import { join } from 'path';

const config = {
  system: {
    dirs: {
      workflows: [join(process.cwd(), 'dist', 'workflows')],
    },
  },
  db: {
    Aliases: { workflow: 'default' },
  },
};

export default config;
```

3. Resolve `WorkflowWorker` once at boot, in every process that should run instances. Without it, nothing runs: instances wait in the table.

```ts sample
import { DI } from '@spinajs/di';
import { WorkflowWorker } from '@spinajs/workflow';

export async function bootWorkflows(): Promise<void> {
  await DI.resolve(WorkflowWorker);
}
```

4. Start an instance from your code, with an id taken from the business key. `start()` is idempotent on the id: a second call with the same id starts nothing and answers `created: false`. Read the instance with `get()`.

```ts sample
import { DI } from '@spinajs/di';
import { WorkflowService } from '@spinajs/workflow';

export async function onSignup(customerId: number, email: string): Promise<{ id: string; created: boolean }> {
  const workflows = await DI.resolve(WorkflowService);
  return workflows.start('customer-onboarding', { customerId, email, plan: 'free' }, { id: `onboarding:${customerId}` });
}

export async function onboardingStatus(customerId: number) {
  const workflows = await DI.resolve(WorkflowService);
  const view = await workflows.get(`onboarding:${customerId}`);
  if (!view) return undefined;
  return {
    status: view.status,
    wakesAt: view.wakeAt === null ? null : new Date(view.wakeAt).toISOString(),
    result: view.result,
    error: view.error?.message ?? null,
  };
}
```

## How it works

1. `start()` inserts a `running` row in `__workflow`, with the input as JSON. It needs the workflow registered in this process too, or it throws `WorkflowNotRegistered`.
2. Each `workflow.tick` ms, the worker claims due instances with a fenced row lease, up to `workflow.concurrency` per replica. One replica runs an instance at a time.
3. An activation runs `run(ctx)` from the top. A step with a journal row returns its recorded result without running; the first step without one runs and writes its row.
4. `ctx.sleep('3d')` records its wake time on the database clock and parks the instance as `sleeping`. Three days later a tick claims it, `run` replays the two finished steps from the journal and goes on.
5. A step that throws is retried under its `retry`, else the `@Workflow` option, else `workflow.retry` (3 attempts, exponential, 1 s to 5 min). A backoff parks the instance; the attempt runs in a later activation. A `NonRetryableError` fails at once.
6. The return value of `run` is stored as the result, and the instance ends `completed`. A final step failure ends it `failed` with reason `error`; passing `timeout` ends it `failed` with reason `timeout`.

A crash after a step body returned but before its row committed runs the body again on the next owner, so a step runs **at least once**. That is why the mails carry an idempotency key. See [Guarantees](../05-operations.md#guarantees).

## Variations

- **Start by class.** `start(CustomerOnboarding, input, { id })` types the input against the class.
- **Stop on purpose.** `ctx.fail('blocked customer', { customerId })` ends the instance `failed` with reason `fail`; `error.message` is `'blocked customer'` and `error.details` keeps the details.
- **Handle a step that failed for good.** A final failure rejects with `WorkflowStepFailed` (`step`, `errorName`, `error`). Catch it in `run` to take another path; the failure stays journaled, and a replay rejects the same way.
- **Retry only some errors.** `retry: { attempts: 5, retryOn: (err) => err instanceof TimeoutError }` retries only what `retryOn` accepts; `NonRetryableError` is never retried.
- **Large or private results.** `{ persistResult: false }` stores no result; a replay resolves `undefined`. A result above `workflow.maxStepResultBytes` (256 KiB) fails the step with `WorkflowStepResultTooLarge`.
- **Sleep until a date.** `ctx.sleepUntil(new Date(ctx.input.trialEndsAt), 'trial-end')` wakes at an instant instead of after a duration.
- **Inject services.** The engine resolves the workflow class through DI, so `@Autoinject` fields work in it.

## Pitfalls

- **Time and randomness outside steps.** `Date.now()`, `new Date()` and `Math.random()` in `run` give another value on every replay; the compiler warns (`WF004`). Use `ctx.now()`, `ctx.uuid()` and `ctx.random()`, which are journaled.
- **Side effects outside steps.** Code between steps runs again on every replay. Only what is inside `ctx.step` runs once per success.
- **Nesting.** A durable call inside a step body (`ctx.step` inside `ctx.step`) throws `WorkflowNestingError`.
- **Results come back as JSON.** A `Date` returned by a step is a string on replay, and `undefined` keys drop. Return plain data.
- **State in class fields.** Fields do not survive a replay. Keep state in local variables built from step results.
- **Changing code under running instances.** Adding, removing or reordering durable calls fails running instances with `NonDeterminismError`. Ship such a change as a new version: [Repair failed instances and ship a changed workflow](06-repair-and-ship-a-new-version.md).
- **A web process that only starts instances** still needs `system.dirs.workflows`, so the registry knows the workflow. It does not need `WorkflowWorker`.

## See also

- [Steps and replay](../01-steps-and-replay.md)
- [Operations](../05-operations.md)
- [Wait for an approval, with reminders and a deadline](02-wait-for-an-approval.md)
- [Test a workflow with a fake clock](07-test-with-a-fake-clock.md)
