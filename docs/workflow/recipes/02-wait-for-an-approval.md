# Wait for an approval, with reminders and a deadline

An expense above a limit needs a manager's decision. The process must stop until the manager answers, remind them every two days, give up after three reminders, and accept a decision only from someone allowed to approve that expense. `ctx.waitForEvent` parks the instance until a signal arrives or the timeout passes; `WorkflowService.signal()` delivers the decision from your code or an endpoint.

## When to use

- A process waits for a person: an approval, a confirmation, a document upload.
- A process waits for another system: a payment webhook, a carrier's delivery notice.
- The wait needs a deadline, reminders, or a check of who answered.

## What you need

- Packages: `@spinajs/workflow`; for permissioned waits, `@spinajs/authz-workflow` with `@spinajs/authz`, or your own `SignalAuthorizer`
- A running worker and the migrations: [Run a multi-step process that survives restarts](01-run-a-process-that-survives-restarts.md)

## Steps

1. Wait for the signal in the workflow. Loop with a `timeout` to send reminders, and require a `permission` on a `resource` so only an allowed signer counts.

```ts sample
import { Workflow, WorkflowDefinition, type WorkflowContext } from '@spinajs/workflow';

interface Expense {
  expenseId: string;
  managerEmail: string;
  amount: number;
}

interface Decision {
  approve: boolean;
  comment?: string;
}

type Outcome = 'approved' | 'rejected' | 'expired';

async function notifyManager(expense: Expense, reminder: number): Promise<void> {
  void [expense, reminder];
}

async function recordDecision(expenseId: string, outcome: Outcome, signer: string | undefined): Promise<void> {
  void [expenseId, outcome, signer];
}

@Workflow('expense-approval')
export class ExpenseApproval extends WorkflowDefinition<Expense, Outcome> {
  public async run(ctx: WorkflowContext<Expense>): Promise<Outcome> {
    await ctx.step('notify-manager', () => notifyManager(ctx.input, 0));

    for (let reminder = 1; reminder <= 3; reminder++) {
      const decision = await ctx.waitForEvent<Decision>('decision', {
        timeout: '2d',
        permission: 'expense:approve',
        resource: { type: 'expense', id: ctx.input.expenseId },
      });
      if (decision) {
        const outcome: Outcome = decision.payload.approve ? 'approved' : 'rejected';
        await ctx.step('record-decision', () => recordDecision(ctx.input.expenseId, outcome, decision.principal));
        return outcome;
      }
      await ctx.step(`remind:${reminder}`, () => notifyManager(ctx.input, reminder));
    }

    await ctx.step('record-expiry', () => recordDecision(ctx.input.expenseId, 'expired', undefined));
    return 'expired';
  }
}
```

2. Decide who may sign. The default `DenyAllSignalAuthorizer` rejects every signal of a permissioned wait. Add `import '@spinajs/authz-workflow';` to the application entry to decide with `@spinajs/authz` ([authz-workflow](../../authz-workflow/README.md)), or register your own `SignalAuthorizer`:

```ts sample
import { Injectable } from '@spinajs/di';
import { SignalAuthorizer } from '@spinajs/workflow';

async function isApproverOf(userId: string, expenseId: string): Promise<boolean> {
  return userId.length > 0 && expenseId.length > 0;
}

@Injectable(SignalAuthorizer)
export class ExpenseSignalAuthorizer extends SignalAuthorizer {
  public async authorize(
    principal: string | undefined,
    permission: string,
    resource: Record<string, unknown> | undefined,
  ): Promise<boolean> {
    if (permission !== 'expense:approve' || !principal?.startsWith('user:')) return false;
    return isApproverOf(principal.slice('user:'.length), String(resource?.id));
  }
}
```

3. Send the signal from your code, naming the signer as `principal`. A `dedupKey` makes a resent request harmless.

```ts sample
import { DI } from '@spinajs/di';
import { WorkflowNotFound, WorkflowService } from '@spinajs/workflow';

export async function decideExpense(expenseId: string, userId: string, approve: boolean, requestId: string): Promise<'accepted' | 'too-late' | 'forbidden' | 'unknown'> {
  const workflows = await DI.resolve(WorkflowService);
  try {
    const { accepted, reason } = await workflows.signal(`expense:${expenseId}`, 'decision', { approve }, {
      principal: `user:${userId}`,
      dedupKey: requestId,
    });
    if (accepted) return 'accepted';
    return reason === 'forbidden' ? 'forbidden' : 'too-late';
  } catch (err) {
    if (err instanceof WorkflowNotFound) return 'unknown';
    throw err;
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant App as App code
  participant Svc as WorkflowService
  participant Db as Workflow tables
  participant Eng as WorkflowEngine
  participant Auth as SignalAuthorizer
  Eng->>Db: waitForEvent finds no signal
  Eng->>Db: park instance as waiting for decision
  App->>Svc: signal(id, decision, payload, principal)
  Svc->>Auth: authorize, as the wait is pending
  Auth-->>Svc: true
  Svc->>Db: insert pending event and set instance running
  Eng->>Db: claim instance, replay run, wait reads oldest pending decision
  Eng->>Auth: authorize(principal, permission, resource)
  Auth-->>Eng: true
  Eng->>Db: mark event consumed, journal the wait
```

1. The first `waitForEvent` journals a pending wait with its timeout, permission and resource, and parks the instance as `waiting` with `WaitingFor = 'decision'` and a wake time at the timeout.
2. `signal()` stores the event and, in the same transaction, wakes an instance that waits for that name. A signal that arrives before the wait is buffered and consumed later. A signal it does not store answers `{ accepted: false, reason }`: `ended` for an ended instance, `duplicate` for a `dedupKey` the instance already has, `forbidden` for a signer the pending wait does not allow.
3. The next activation replays `run`. The wait takes the oldest pending event of its name. For a permissioned wait it asks `SignalAuthorizer` first: a denied event is marked `rejected` and skipped, so a wrong signer cannot end the wait.
4. When the timeout passes with no accepted event, the wait resolves `undefined` and the loop sends a reminder.

When a wait of that name is already pending, `signal()` asks the authorizer at once and answers `reason: 'forbidden'` without storing a refused signal; a signal sent before the wait is reached is stored unchecked. Either way the wait checks again when it consumes the signal. See [Timers and signals](../02-timers-and-signals.md#permissioned-waits).

## Variations

- **Over HTTP.** `@spinajs/workflow-http` exposes `POST /workflow/instances/:id/signals/:name` and stamps the signal with the caller, so the wait's permission is checked against the logged-in user ([workflow-http](../../workflow-http/README.md)).
- **A signer deactivated before the check.** With `@spinajs/users`, `import '@spinajs/users/workflow'` reads the signer again when the wait consumes the signal ([Signals are checked as their signer](../../users/20-signals-checked-as-signer.md)).
- **No permission.** Leave out `permission` for a signal from a trusted system, such as a payment webhook your code has already verified.
- **A deadline for the whole process.** `@Workflow('expense-approval', { timeout: '14d' })` fails the instance with reason `timeout` when it passes, wherever it waits.

## Pitfalls

- **Permissioned waits with no authorizer.** Every signal is refused and the wait runs into its timeout; a signal to a pending wait is answered `forbidden` at once. Doctor `WF002` warns about this.
- **Racing a wait.** A wait that loses a `Promise.race` stays pending and consumes later signals of its name. Loop with a `timeout` instead, as above.
- **Names.** Event names cannot contain `#` or `*`; `signal()` and `waitForEvent()` refuse them.
- **Signals to a missing instance.** `signal()` throws `WorkflowNotFound`; it does not buffer for an instance that does not exist yet. Start the instance first.
- **An authorizer that throws** decides nothing: the event is stored or stays pending, and the next activation asks again.

## See also

- [Timers and signals](../02-timers-and-signals.md)
- [authz-workflow](../../authz-workflow/README.md)
- [workflow-http](../../workflow-http/README.md)
- [Run a multi-step process that survives restarts](01-run-a-process-that-survives-restarts.md)
