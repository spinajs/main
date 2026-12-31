# Let only a role approve a workflow step

A workflow stops at an approval and waits for a signal. Anyone allowed to call the signal route could send it, so the wait itself asks for a permission: `@spinajs/authz-workflow` checks the principal that signed the signal with `@spinajs/authz` and lets the wait consume it only when the check allows. A signal from anyone else is refused and the workflow keeps waiting.

## When to use

- A purchase order, payout or contract waits for someone with the right role to approve it.
- People signal through the HTTP API of `@spinajs/workflow-http`, which any holder of `workflow:signal` may call.
- Your own service code sends signals for its users and the workflow must not trust the caller blindly.

## What you need

- Packages: `@spinajs/workflow`, `@spinajs/authz-workflow`, `@spinajs/authz`, `@spinajs/authz-rbac`; `@spinajs/workflow-http` for the HTTP route.
- A running workflow setup: tables migrated and a `WorkflowWorker` resolved ([`@spinajs/workflow`](../../workflow/README.md)).
- The root authz domain booted with the RBAC model ([Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md)).

## Steps

1. Declare the permission the wait asks for and a role that grants it. People who approve through HTTP also need `workflow:signal`, which `@spinajs/workflow-http` declares for the route.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: {
      'order:approve': { description: 'Approve a purchase order' },
    },
    models: ['RbacModel'],
    rbac: {
      roles: {
        'order.approver': { grants: ['order:approve', 'workflow:signal'] },
      },
    },
  },
};
```

2. Assign the role. Without `-s` the assignment is at `$global`: the user may approve every order.

```sh
npx spinajs authz:assign user:42 order.approver
```

3. Import `@spinajs/authz-workflow` once in the application entry. Its `AuthzSignalAuthorizer` replaces the default `DenyAllSignalAuthorizer`, which rejects every signal of a permissioned wait.
4. Give the wait a `permission` and the instance's `resource` with its `id`. The event the wait returns carries the `principal` that signed it, so the workflow can record who approved.

```ts sample
import '@spinajs/authz-workflow';
import { Workflow, WorkflowDefinition, type WorkflowContext } from '@spinajs/workflow';

interface PurchaseOrder {
  id: string;
  amount: number;
}

interface Decision {
  ok: boolean;
  note?: string;
}

type Outcome = 'approved' | 'declined' | 'expired';

// stands for the application's own write
declare function recordDecision(orderId: string, approver: string | undefined, decision: Decision): Promise<void>;

@Workflow('purchase-order')
export class PurchaseOrderWorkflow extends WorkflowDefinition<PurchaseOrder, Outcome> {
  public async run(ctx: WorkflowContext<PurchaseOrder>): Promise<Outcome> {
    const decision = await ctx.waitForEvent<Decision>('decision', {
      permission: 'order:approve',
      resource: { type: 'order', id: ctx.input.id },
      timeout: '5d',
    });
    if (!decision) return 'expired';

    await ctx.step('record-decision', () => recordDecision(ctx.input.id, decision.principal, decision.payload));
    return decision.payload.ok ? 'approved' : 'declined';
  }
}
```

5. Send the signal. Over HTTP, `POST /workflow/instances/:id/signals/decision` with `{ "payload": { "ok": true } }` stamps the signed-in caller. From your own code, stamp the caller with `signalPrincipal()`. When the instance already waits, `signal()` checks the signer at once and answers `reason: 'forbidden'` without storing the signal; the HTTP route answers 403. A signal sent before the wait is reached is not checked yet: if your code sends one, check with `authz().assert()` first.

```ts sample
import { DI } from '@spinajs/di';
import { authz } from '@spinajs/authz';
import { Forbidden } from '@spinajs/exceptions';
import { WorkflowService } from '@spinajs/workflow';
import { signalPrincipal } from '@spinajs/workflow-http';

export async function decideOrder(instanceId: string, ok: boolean, note?: string): Promise<boolean> {
  const workflows = await DI.resolve(WorkflowService);
  const { accepted, reason } = await workflows.signal(instanceId, 'decision', { ok, note }, { principal: signalPrincipal(authz().current()) });
  if (reason === 'forbidden') throw new Forbidden('you may not approve this order');
  return accepted;
}
```

## How it works

```mermaid
sequenceDiagram
  participant U as Approver
  participant S as WorkflowService
  participant T as Workflow tables
  participant W as waitForEvent
  participant A as AuthzSignalAuthorizer
  participant Z as AuthzService
  U->>S: signal(id, 'decision', payload, principal)
  opt the wait is already pending
    S->>A: authorize(principal, permission, resource)
    A-->>S: false: answer forbidden, store nothing
  end
  S->>T: store as pending
  S-->>U: accepted (stored)
  W->>T: oldest pending 'decision'
  W->>A: authorize(principal, permission, resource)
  A->>A: SignalPrincipalFactory.principalOf(type:id)
  A->>Z: check(principal, 'order:approve', order:A-1)
  Z-->>A: decision
  A-->>W: true or false
  W->>T: mark consumed, or rejected and try the next one
```

1. `WorkflowService.signal()` stores the signal with its `principal` (a `type:id` key) and answers `{ accepted: true }`. When a permissioned wait of that name is already pending, it asks the authorizer first: a signer it refuses gets `{ accepted: false, reason: 'forbidden' }` and nothing is stored.
2. When the wait runs, it takes the oldest pending signal of its name and calls `SignalAuthorizer.authorize()` with the stamp, the permission and the resource the first run recorded.
3. `AuthzSignalAuthorizer` rebuilds a principal from the stamp through `SignalPrincipalFactory` and asks the domain `authz.workflow.domain` (default `root`).
4. An unconditional allow lets the wait consume the signal. Anything else, a conditional allow included, marks it `rejected`, and the wait goes on to the next pending signal or keeps waiting.
5. A stamp that is missing or not `type:id`, a permission that is not `resource:action` and a resource that is not `{ type, id? }` are rejected without asking authz; the last two also log a warning.

The full list of rules is on the [package page](../README.md). The wait itself is described in [Timers and signals](../../workflow/02-timers-and-signals.md#permissioned-waits).

## Variations

- **Approvers per organisation**: give the role `scopeTypes: ['org']` and assign it with `-s org:7`. The engine must know that an order lies under its org: `@Parent` columns of `@spinajs/authz-orm` models or a resource adapter ([Authorize objects that live outside your database](../../authz/recipes/07-authorize-resources-outside-the-orm.md)). Keep the `id` in the wait's resource: without it no org's approvers pass (see Pitfalls). Inside a tenant of a multi-tenant app the HTTP signal route checks `workflow:signal` at the tenant, so grant it there (`-s tenant:acme`) and keep the approval permission in the narrower scope.
- **Automation signals as `SYSTEM`**: a job may call `signal(id, 'decision', payload, { principal: 'system:system' })`. The shipped principal factories turn a `system` stamp into the `SYSTEM` principal, which authz allows everything. `@spinajs/workflow-http` never writes one, so only your own code can.
- **Wait without a resource**: `waitForEvent('decision', { permission: 'order:approve' })` checks the type `order` from the permission. Only a role held at `$global` passes; a role scoped to an org is rejected.
- **Another domain**: set `authz.workflow.domain` to the domain whose models decide signals.

## Pitfalls

- **`accepted: true` is not an approval.** It means the signal was stored, and, when the wait was already pending, that the signer was allowed at that moment. The wait decides when it consumes it.
- **A wait without an `id` passes only global grants.** A role scoped to one org, or a grant limited to owned rows, is a conditional allow there and is rejected. Name the instance with `resource: { type, id }`.
- **Row conditions never pass.** A grant such as `{ permission: 'order:approve', relation: 'owner' }` gives a conditional allow, and no row is loaded to settle it, so the signal is rejected. Grant approvers a plain permission.
- **Forgetting the import keeps everything rejected.** With only `DenyAllSignalAuthorizer` registered, every signal of a permissioned wait is refused; workflow doctor `WF002` warns about it.
- **An undeclared permission throws.** The check fails, the signal is stored and every activation asks again. Declare the permission in `authz.permissions`.
- **Do not stamp `principalKey(me)` by hand.** A scoped token, a delegation or an impersonation would be checked later with the full identity. `signalPrincipal()` refuses those credentials, as the HTTP route does.
- **The stamp is trusted by default.** A user deactivated after signing still passes; see [Check the signer again when the signal is consumed](03-check-the-signer-when-the-signal-is-consumed.md).

## See also

- [Timers and signals](../../workflow/02-timers-and-signals.md)
- [`@spinajs/workflow-http`](../../workflow-http/README.md): the signal route and the stamp
- [Roles and permissions](../../authz-rbac/03-roles-and-permissions.md) in authz-rbac
- [Require a second person to approve](02-require-a-second-person-to-approve.md)
