# Let users answer a waiting workflow over HTTP

A workflow that waits for a person (an approval, a confirmation, a document check) resumes when someone sends it a signal. `POST /workflow/instances/:id/signals/:name` stores the signal stamped with the caller, and a permissioned wait checks that caller again before it takes the signal. This recipe builds an expense approval that only managers can decide.

## When to use

- A workflow pauses with `ctx.waitForEvent()` until a user clicks Approve or Reject in a UI.
- Who may answer depends on a permission, and the workflow must record who answered.
- A client may send the same answer twice (a double click, a retry after a timeout) and it must count once.

## What you need

- Packages: `@spinajs/workflow`, `@spinajs/workflow-http`, `@spinajs/authz`, `@spinajs/authz-rbac`, `@spinajs/authz-workflow`
- A signed-in user per request ([`@spinajs/authn-http`](../../authn-http/README.md)); the principal reaches the controller through [`@spinajs/authz-http`](../../authz-http/03-principal-resolution.md).
- The workflow engine running ([Running the engine](../../workflow/05-operations.md#running-the-engine)).

## Steps

1. Wait for the signal with a permission and a resource. `permission` must be a declared `resource:action` permission; `resource` is the object it is checked on.

```ts sample
import { Workflow, WorkflowDefinition, type WorkflowContext } from '@spinajs/workflow';

interface ExpenseInput {
  expenseId: string;
  amount: number;
}

interface Decision {
  approved: boolean;
  note?: string;
}

// stand for the application's own services
declare function notifyManagers(expenseId: string): Promise<void>;
declare function recordDecision(expenseId: string, decision: Decision, decidedBy: string | undefined): Promise<void>;

@Workflow('expense-approval')
export class ExpenseApprovalWorkflow extends WorkflowDefinition<ExpenseInput, 'approved' | 'rejected' | 'expired'> {
  public async run(ctx: WorkflowContext<ExpenseInput>): Promise<'approved' | 'rejected' | 'expired'> {
    await ctx.step('notify', () => notifyManagers(ctx.input.expenseId));
    const answer = await ctx.waitForEvent<Decision>('decision', {
      timeout: '5d',
      permission: 'expense:approve',
      resource: { type: 'expense', id: ctx.input.expenseId },
    });
    if (!answer) return 'expired';
    // `principal` is the stamp workflow-http wrote: `user:<id>` of the caller
    await ctx.step('record', () => recordDecision(ctx.input.expenseId, answer.payload, answer.principal));
    return answer.payload.approved ? 'approved' : 'rejected';
  }
}
```

2. Declare the permission, grant it to a role, and let callers send signals. `workflow:signal` opens the route; `expense:approve` decides whether the wait takes the signal.

```ts
// config/authz.ts
export default {
  authz: {
    models: ['RbacModel'],
    permissions: {
      'expense:approve': { description: 'Approve or reject an expense' },
    },
    rbac: {
      roles: {
        'expense.manager': { grants: ['expense:approve', 'workflow:signal'] },
      },
    },
  },
};
```

3. Replace the default signal authorizer. `DenyAllSignalAuthorizer` rejects every signal of a permissioned wait; importing `@spinajs/authz-workflow` registers `AuthzSignalAuthorizer`, which asks `@spinajs/authz`. With `@spinajs/users`, also import `@spinajs/users/workflow`, so the signer is loaded again when the wait consumes the signal.

```ts sample
// app entry
import '@spinajs/authz-workflow';
import '@spinajs/users/workflow';
```

4. Send the answer from the UI. The body is optional and takes `payload` (any JSON) and `dedupKey`. A second signal with the same `dedupKey` answers `accepted: false` and is not stored.

```sh
curl -i -X POST localhost:3000/workflow/instances/expense-EX-311/signals/decision \
  -H 'content-type: application/json' -b session.txt \
  -d '{ "payload": { "approved": true, "note": "within budget" }, "dedupKey": "EX-311-decision" }'
# 202 { "accepted": true }
```

5. Check what is waiting. `GET /workflow/instances/:id` lists signals not yet consumed in `pendingEvents`, with their name and signer but never their payload:

```json
{
  "id": "expense-EX-311",
  "status": "waiting",
  "waitingFor": "decision",
  "pendingEvents": [{ "id": "17", "name": "decision", "principal": "user:5f0c2a7e-0d4b-4a3e-9c1f-2b8d7e6a1c90", "receivedAt": 1765613100000 }]
}
```

## How it works

```mermaid
sequenceDiagram
  participant U as Manager
  participant C as WorkflowInstancesController
  participant S as WorkflowService
  participant E as Workflow engine
  participant A as AuthzSignalAuthorizer
  U->>C: POST /workflow/instances/expense-EX-311/signals/decision
  C->>C: @Access workflow:signal
  C->>C: signalPrincipal() stamps user:id, refuses restricted credentials
  C->>S: signal(id, decision, payload, principal, dedupKey)
  S-->>C: accepted true, instance woken
  C-->>U: 202
  E->>E: run() replays to waitForEvent decision
  E->>A: authorize(user:id, expense:approve, expense EX-311)
  A-->>E: allow, the wait returns the signal
  A-->>E: deny, the signal is marked rejected and the wait goes on
```

1. `@Access('workflow:signal')` checks the route. It does not know the workflow's own permission.
2. `signalPrincipal()` turns the request's principal into `type:id` (`principalKey`). The stamp holds the identity only, so a credential with less authority than its identity is refused with 403: a scoped token (ceiling), a delegation, an impersonation, a share link, a principal with companions. `system`, `unattended` and `anonymous` principals are refused too.
3. `WorkflowService.signal()` stores the signal. It answers `accepted: false` when the instance has ended or the `dedupKey` was used, 404 when the instance does not exist.
4. The engine runs the wait. `AuthzSignalAuthorizer` checks the stamped principal for `expense:approve` on `expense:EX-311` at that moment, not when the signal was sent. A denied signal is marked `rejected`, and the wait keeps waiting for the next one.

Details: [Permissioned waits](../../workflow/02-timers-and-signals.md#permissioned-waits) and the [`@spinajs/authz-workflow` README](../../authz-workflow/README.md).

## Variations

- **A wait without a permission** takes the first signal of its name from anyone who holds `workflow:signal`. Use it for signals only trusted operators send.
- **A type-level check.** Leave `resource` out and the permission is checked on its resource type (`expense`), for roles granted on every expense. A role held in one scope does not pass such a wait.
- **Signals from your own code.** A controller of your app can call `WorkflowService.signal(id, name, payload, { principal })` itself; then your code decides who signs ([authz-workflow](../../authz-workflow/README.md)).
- **Reminders while waiting.** Loop over `waitForEvent` with a timeout and send a reminder step between waits ([Signals](../../workflow/02-timers-and-signals.md#signals)).

## Pitfalls

- **202 does not mean approved.** The route accepts any signal from a holder of `workflow:signal`; a caller without `expense:approve` gets 202 too, and the wait rejects the signal later. Ask before you show the button, for example with the [client access API](../../authz-http/07-client-access-api.md).
- **No `@spinajs/authz-workflow`, no answer.** The default `DenyAllSignalAuthorizer` rejects every signal of a permissioned wait, so the instance waits until its timeout. Doctor `WF002` warns about it.
- **An undeclared permission keeps signals pending.** A wait permission missing from `authz.permissions` makes the check throw, and a throwing authorizer decides nothing: the signal stays pending.
- **API tokens restricted to a scope cannot sign.** A token with a ceiling, an impersonating admin or a share link gets 403 from this route, even with `workflow:signal`. Sign in as the user.
- **Signal names cannot contain `#` or `*`**; the route answers 400.

## See also

- [Timers and signals](../../workflow/02-timers-and-signals.md) in workflow
- [Signals are checked as their signer](../../users/20-signals-checked-as-signer.md) in users
- [Start and operate workflow instances over HTTP](01-start-and-operate-instances-over-http.md)
- [Give each team the workflow permissions it needs](03-give-each-team-the-workflow-permissions.md)
