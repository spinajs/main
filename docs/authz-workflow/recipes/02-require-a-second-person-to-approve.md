# Require a second person to approve

A four-eyes rule: the person who asked for a payout must not approve it, even when they hold the approver role. Authz decides who may approve at all; the workflow compares the approver with the requester and keeps waiting until someone else signs.

## When to use

- Payouts, refunds or access requests where the requester may hold the approver role too.
- A change needs two different approvers before it goes live.

## What you need

- Packages: `@spinajs/workflow`, `@spinajs/authz-workflow`, `@spinajs/authz`, `@spinajs/workflow-http`
- A permissioned wait and an approver role set up as in [Let only a role approve a workflow step](01-let-only-a-role-approve-a-step.md), here with the permission `payout:approve`.

## Steps

1. Start the workflow from your own code and put the requester's stamp into the input. `signalPrincipal()` builds the same `type:id` key that a signal of that user carries. Give the instance an `id` you can find again; `start` is idempotent on it.
2. Wait with the permission, as in recipe 1. Compare `event.principal` with the requester; on a match, log it and wait again.
3. Keep one deadline for all rounds: read it with `ctx.now()`, which is journaled, and pass what is left as the timeout.

```ts sample
import '@spinajs/authz-workflow';
import { DI } from '@spinajs/di';
import { authz } from '@spinajs/authz';
import { Workflow, WorkflowDefinition, WorkflowService, type WorkflowContext } from '@spinajs/workflow';
import { signalPrincipal } from '@spinajs/workflow-http';

interface Payout {
  id: string;
  amount: number;
  requestedBy: string;
}

type Outcome = 'paid' | 'declined' | 'expired';

const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;

// stands for the application's own payment call
declare function pay(payoutId: string, approver: string): Promise<void>;

@Workflow('payout')
export class PayoutWorkflow extends WorkflowDefinition<Payout, Outcome> {
  public async run(ctx: WorkflowContext<Payout>): Promise<Outcome> {
    const deadline = ctx.now() + THREE_DAYS;

    for (;;) {
      const left = deadline - ctx.now();
      if (left <= 0) return 'expired';

      const decision = await ctx.waitForEvent<{ ok: boolean }>('decision', {
        permission: 'payout:approve',
        resource: { type: 'payout', id: ctx.input.id },
        timeout: left,
      });
      if (!decision) return 'expired';

      if (decision.principal === ctx.input.requestedBy) {
        ctx.log.warn(`payout ${ctx.input.id}: the requester tried to approve it`);
        continue;
      }

      if (!decision.payload.ok) return 'declined';
      const approver = decision.principal ?? 'unknown';
      await ctx.step('pay', () => pay(ctx.input.id, approver));
      return 'paid';
    }
  }
}

export async function requestPayout(payoutId: string, amount: number): Promise<string> {
  const requestedBy = signalPrincipal(authz().current());
  const workflows = await DI.resolve(WorkflowService);
  const { id } = await workflows.start('payout', { id: payoutId, amount, requestedBy } satisfies Payout, { id: `payout-${payoutId}` });
  return id;
}
```

## How it works

- The wait checks `payout:approve` when it consumes a signal ([recipe 1](01-let-only-a-role-approve-a-step.md#how-it-works)). The signal of a signer without the permission is refused or marked `rejected`, and never reaches the workflow code.
- A signer with the permission is consumed and returned with its `principal`. The comparison with `requestedBy` runs in the workflow, so the requester's own approval is consumed and ignored.
- Every `waitForEvent('decision')` in the loop gets its own journal key (`wait:decision#1`, `#2`, ...), so a replay hands each round the signal it consumed the first time ([Journal keys](../../workflow/01-steps-and-replay.md#journal-keys-and-fan-outs)).
- `ctx.now()` returns the same value on every replay, so the deadline does not move when the instance wakes up again.

## Variations

- **Two different approvers**: collect signers until two distinct ones agree.

```ts sample
import type { WorkflowContext } from '@spinajs/workflow';

export async function twoApprovals(ctx: WorkflowContext<{ id: string; requestedBy: string }>): Promise<boolean> {
  const approvers = new Set<string>();
  while (approvers.size < 2) {
    const decision = await ctx.waitForEvent<{ ok: boolean }>('decision', {
      permission: 'payout:approve',
      resource: { type: 'payout', id: ctx.input.id },
      timeout: '7d',
    });
    if (!decision?.principal) return false;
    if (decision.principal === ctx.input.requestedBy) continue;
    if (!decision.payload.ok) return false;
    approvers.add(decision.principal);
  }
  return true;
}
```

- **Different permissions per round**: wait for `'review'` with `payout:review`, then for `'decision'` with `payout:approve`. Each wait checks its own permission.
- **Tell the requester**: run a `ctx.step` that sends a notification when a self-approval is ignored, so the UI does not look stuck.

## Pitfalls

- **Never take `requestedBy` from the request body.** A caller of `POST /workflow/instances` sends any input it likes, so it could name someone else as the requester. Set it on the server from the signed-in principal, as `requestPayout` does.
- **Compare stamps, not user ids.** `decision.principal` is a `type:id` key such as `user:42`. Build the requester's value with `signalPrincipal()` (or `principalKey()` from `@spinajs/principal`) so both sides have the same form.
- **The four-eyes rule is not an authz rule.** `authz().can(requester, 'payout:approve', ...)` still says yes for a requester who holds the role. Hide the approve button in the UI by comparing with the requester too.
- **A conditional grant cannot express "not the requester" here.** The authorizer rejects every conditional allow, because no row is loaded.

## See also

- [Let only a role approve a workflow step](01-let-only-a-role-approve-a-step.md)
- [Steps and replay](../../workflow/01-steps-and-replay.md)
- [Timers and signals](../../workflow/02-timers-and-signals.md)
