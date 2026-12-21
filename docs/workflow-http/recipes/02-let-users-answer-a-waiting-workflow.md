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

4. Send the answer from the UI. The body is optional and takes `payload` (any JSON) and `dedupKey`. A second signal with the same `dedupKey` answers `accepted: false` with `reason: "duplicate"` and is not stored. When the instance already waits, a caller without `expense:approve` gets 403.

```sh
curl -i -X POST localhost:3000/workflow/instances/expense-EX-311/signals/decision \
  -H 'content-type: application/json' -b session.txt \
  -d '{ "payload": { "approved": true, "note": "within budget" }, "dedupKey": "EX-311-decision" }'
# 202 { "accepted": true }, or 403 when the waiting step refuses the signer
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
  S->>A: authorize, when the wait is pending
  S-->>C: accepted true, instance woken, or forbidden
  C-->>U: 202, or 403 when refused
  E->>E: run() replays to waitForEvent decision
  E->>A: authorize(user:id, expense:approve, expense EX-311)
  A-->>E: allow, the wait returns the signal
  A-->>E: deny, the signal is marked rejected and the wait goes on
```

1. `@Access('workflow:signal')` checks the route. It does not know the workflow's own permission.
2. `signalPrincipal()` turns the request's principal into `type:id` (`principalKey`). The stamp holds the identity only, so a credential with less authority than its identity is refused with 403: a scoped token (ceiling), a delegation, an impersonation, a share link, a principal with companions. `system`, `unattended` and `anonymous` principals are refused too.
3. `WorkflowService.signal()` asks `AuthzSignalAuthorizer` first when the wait is already pending; a signer it refuses gets 403 and nothing is stored. Otherwise it stores the signal. It answers `accepted: false` with a `reason` when the instance has ended (`ended`) or the `dedupKey` was used (`duplicate`), 404 when the instance does not exist.
4. The engine runs the wait. `AuthzSignalAuthorizer` checks the stamped principal for `expense:approve` on `expense:EX-311` again at that moment; this check is the one that counts. A denied signal is marked `rejected`, and the wait keeps waiting for the next one.

Details: [Permissioned waits](../../workflow/02-timers-and-signals.md#permissioned-waits) and the [`@spinajs/authz-workflow` README](../../authz-workflow/README.md).

## Variations

- **A wait without a permission** takes the first signal of its name from anyone who holds `workflow:signal`. Use it for signals only trusted operators send.
- **A type-level check.** Leave `resource` out and the permission is checked on its resource type (`expense`), for roles granted on every expense. A role held in one scope does not pass such a wait.
- **Signals from your own code.** A controller of your app can call `WorkflowService.signal(id, name, payload, { principal })` itself; then your code decides who signs ([authz-workflow](../../authz-workflow/README.md)).
- **Reminders while waiting.** Loop over `waitForEvent` with a timeout and send a reminder step between waits ([Signals](../../workflow/02-timers-and-signals.md#signals)).
- **In a multi-tenant app** the route checks `workflow:signal` at the request's tenant. Approvers who hold `expense:approve` in a team need `workflow:signal` at the tenant as well, for example by adding it to the role every member has: `'tenant.member': { grants: ['workflow:signal'] }`. Then keep a permission on every wait: one without takes the signal of any member.

## Pitfalls

- **202 does not mean approved.** A caller without `expense:approve` gets 403 only when the instance already waits. A signal sent earlier gets 202 and is rejected when the wait consumes it, and so is a signal whose signer loses the permission before that. Ask before you show the button, for example with the [client access API](../../authz-http/07-client-access-api.md).
- **No `@spinajs/authz-workflow`, no answer.** The default `DenyAllSignalAuthorizer` refuses every signal of a permissioned wait, so callers get 403 and the instance waits until its timeout. Doctor `WF002` warns about it.
- **An undeclared permission keeps signals pending.** A wait permission missing from `authz.permissions` makes the check throw, and a throwing authorizer decides nothing: the signal stays pending.
- **API tokens restricted to a scope cannot sign.** A token with a ceiling, an impersonating admin or a share link gets 403 from this route, even with `workflow:signal`. Sign in as the user.
- **Signal names cannot contain `#` or `*`**; the route answers 400.

## See also

- [Timers and signals](../../workflow/02-timers-and-signals.md) in workflow
- [Signals are checked as their signer](../../users/20-signals-checked-as-signer.md) in users
- [Start and operate workflow instances over HTTP](01-start-and-operate-instances-over-http.md)
- [Give each team the workflow permissions it needs](03-give-each-team-the-workflow-permissions.md)
