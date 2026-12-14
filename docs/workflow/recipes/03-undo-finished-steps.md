# Undo finished steps when a later step fails

An order reserves stock, charges the card and books a courier. When the courier cannot be booked, the charge must be refunded and the stock released, in that order. Give each step that changes another system a `compensate` function. When the run fails, the engine runs the compensations of the finished steps, newest first, each journaled once. This is the saga pattern, without a coordinator service.

## When to use

- Steps change other systems (payments, stock, bookings) that a database transaction cannot roll back.
- A later failure, an explicit business rule or an instance deadline must undo what already happened.
- Undoing must itself survive crashes and be retried until it succeeds.

## What you need

- Packages: `@spinajs/workflow`, `@spinajs/durable` (for `NonRetryableError`)
- A running worker: [Run a multi-step process that survives restarts](01-run-a-process-that-survives-restarts.md)

## Steps

1. Pass `compensate` to every step whose effect must be undone. It receives the step's result and a `CompensationContext`.
2. Fail the run when the process cannot go on: let a step fail for good (a `NonRetryableError` or exhausted retries), or call `ctx.fail(reason, details)` for a business rule.

```ts sample
import { NonRetryableError } from '@spinajs/durable';
import { Workflow, WorkflowDefinition, type CompensationContext, type WorkflowContext } from '@spinajs/workflow';

interface Order {
  orderId: string;
  sku: string;
  quantity: number;
  amountCents: number;
}

async function reserveStock(sku: string, quantity: number): Promise<string> {
  return `rsv-${sku}-${quantity}`;
}
async function releaseStock(reservationId: string): Promise<void> {
  void reservationId;
}
async function charge(orderId: string, amountCents: number): Promise<{ chargeId: string; flagged: boolean }> {
  return { chargeId: `ch-${orderId}`, flagged: amountCents > 1_000_000 };
}
async function refund(chargeId: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new Error('refund aborted');
}
async function bookCourier(orderId: string): Promise<string> {
  throw new NonRetryableError(`no courier for ${orderId}`);
}

@Workflow('order-fulfilment', { timeout: '7d' })
export class OrderFulfilment extends WorkflowDefinition<Order, string> {
  public async run(ctx: WorkflowContext<Order>): Promise<string> {
    const { orderId, sku, quantity, amountCents } = ctx.input;

    await ctx.step('reserve-stock', () => reserveStock(sku, quantity), {
      compensate: (reservationId) => releaseStock(reservationId),
    });

    const payment = await ctx.step('charge', () => charge(orderId, amountCents), {
      compensate: async (result, comp: CompensationContext) => {
        comp.log.info(`refunding ${result.chargeId} of ${comp.instanceId}`);
        await refund(result.chargeId, comp.signal);
      },
    });

    if (payment.flagged) ctx.fail('fraud-check', { chargeId: payment.chargeId });

    return ctx.step('book-courier', () => bookCourier(orderId));
  }
}
```

3. Read the outcome. The instance ends `compensated`, with the original reason and error kept.

```ts sample
import { DI } from '@spinajs/di';
import { WorkflowService } from '@spinajs/workflow';

export async function fulfilmentOutcome(orderId: string): Promise<string> {
  const workflows = await DI.resolve(WorkflowService);
  const view = await workflows.get(`order:${orderId}`);
  if (!view) return 'unknown order';
  if (view.status === 'compensated') return `rolled back: ${view.error?.step ?? view.reason}: ${view.error?.message}`;
  if (view.status === 'failed' && view.reason === 'compensation-failed') return 'rollback failed, an operator must look at it';
  return view.status;
}
```

## How it works

1. A step's `compensate` is registered once the step succeeds. A step that failed has nothing to undo.
2. When `run` fails (a step failure, `ctx.fail()`, or the `@Workflow` `timeout`), the instance goes `compensating`.
3. The engine runs the registered compensations newest first, in the order the step results committed: here `charge`, then `reserve-stock`. Each is journaled once as `compensate:<step>` and retried under its step's retry policy.
4. The instance ends `compensated` with the original `reason` (`error`, `fail` or `timeout`) and error. If a compensation fails for good, it ends `failed` with reason `compensation-failed` and the original failure in `error.details`; `retry()` resumes the pass from that compensation.

To find the compensations after a restart, the engine replays `run` with only recorded outcomes. See [Sagas](../03-sagas.md).

## Variations

- **Undo on cancel.** `cancel()` ends a running, sleeping or waiting instance `cancelled` without compensating. Set `workflow.compensateOnCancel: true` to run the compensations first; the instance still ends `cancelled`.

```json
{ "workflow": { "compensateOnCancel": true } }
```

- **Slow compensations.** A compensation running longer than `workflow.compensationTimeout` (default 3 × `workflow.leaseTtl`) has `comp.signal` aborted and is retried. Pass the signal to your HTTP client so the attempt really stops.
- **Undo with follow-up work.** A compensation cannot make durable calls. When undoing needs several journaled steps, emit a queue job or start another workflow instance from it, with an id derived from `comp.instanceId` so a repeat starts nothing new.

## Pitfalls

- **Compensations run at least once.** A crash after the body and before its row committed runs it again. Make them idempotent: refund by charge id, release by reservation id.
- **No durable calls inside.** Calling the outer `ctx` inside a compensation throws `WorkflowNestingError`.
- **Non-determinism is not compensated.** An instance that failed with `non-determinism` (code changed under it) keeps its effects. Ship such changes as a new version ([Repair failed instances and ship a changed workflow](06-repair-and-ship-a-new-version.md)).
- **A step failure you catch** in `run` does not fail the run, so nothing is compensated. Rethrow or call `ctx.fail` when the process must roll back.

## See also

- [Sagas](../03-sagas.md)
- [Operations](../05-operations.md)
- [Repair failed instances and ship a changed workflow](06-repair-and-ship-a-new-version.md)
