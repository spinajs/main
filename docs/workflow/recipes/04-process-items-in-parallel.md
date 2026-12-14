# Process many items in parallel, durably

A month-end run renders and sends an invoice for each of 200 customers, five at a time. After a crash it must resume: customers already done stay done, the others continue. `ctx.all(items, fn, { concurrency })` runs one named branch per item, so every branch's steps replay to their own item whatever order they finished in.

## When to use

- One instance handles a list of items and the work per item is a few steps.
- The items run in parallel, with a limit on how many at a time.
- One item failing must not lose the work of the others.

## What you need

- Packages: `@spinajs/workflow`
- A running worker: [Run a multi-step process that survives restarts](01-run-a-process-that-survives-restarts.md)

## Steps

1. Load the list inside a step, so a replay works on the same list.
2. Run one branch per item with `ctx.all`. A branch may await non-durable work (a lookup, a file read) before its first step.
3. Catch `WorkflowStepFailed` inside the branch to record a failed item and go on with the rest.

```ts sample
import { Workflow, WorkflowDefinition, WorkflowStepFailed, type WorkflowContext } from '@spinajs/workflow';

interface BillingRun {
  period: string;
}

interface ItemResult {
  customerId: number;
  status: 'sent' | 'failed';
  error?: string;
}

async function customersToBill(period: string): Promise<number[]> {
  return period.length > 0 ? [101, 102, 103] : [];
}
async function priceListFor(customerId: number): Promise<string> {
  return `standard-${customerId}`;
}
async function renderInvoice(customerId: number, priceList: string, period: string): Promise<string> {
  return `invoices/${period}/${customerId}-${priceList}.pdf`;
}
async function sendInvoice(customerId: number, file: string): Promise<void> {
  void [customerId, file];
}

@Workflow('monthly-billing')
export class MonthlyBilling extends WorkflowDefinition<BillingRun, { sent: number; failed: ItemResult[] }> {
  public async run(ctx: WorkflowContext<BillingRun>) {
    const customers = await ctx.step('list-customers', () => customersToBill(ctx.input.period));

    const results = await ctx.all(
      customers,
      async (customerId): Promise<ItemResult> => {
        const priceList = await priceListFor(customerId);
        try {
          const file = await ctx.step('render', () => renderInvoice(customerId, priceList, ctx.input.period));
          await ctx.step('send', () => sendInvoice(customerId, file));
          return { customerId, status: 'sent' };
        } catch (err) {
          if (err instanceof WorkflowStepFailed) return { customerId, status: 'failed', error: err.message };
          throw err;
        }
      },
      { concurrency: 5 },
    );

    const failed = results.filter((r) => r.status === 'failed');
    return { sent: results.length - failed.length, failed };
  }
}
```

4. Start it once per period: the id makes a second start for the same month a no-op.

```ts sample
import { DI } from '@spinajs/di';
import { WorkflowService } from '@spinajs/workflow';

export async function startBilling(period: string): Promise<boolean> {
  const workflows = await DI.resolve(WorkflowService);
  const { created } = await workflows.start('monthly-billing', { period }, { id: `billing:${period}` });
  return created;
}
```

## How it works

1. `ctx.all` names one branch per item by its index before any branch runs. The steps of each branch get keys of their own (`step:render#1@<branch>`), so a replay hands every branch its own recorded results.
2. With `concurrency: 5`, at most five branches run at a time. Each item keeps the branch of its index, whichever branch finishes first.
3. A step waiting out a retry backoff parks the instance only when every branch in flight is parked. The others go on first; the instance wakes at the earliest wake time.
4. After a crash, the next activation replays `run`: finished items return their journaled results at once, and the unfinished ones run their remaining steps.
5. `ctx.all` returns the results in item order, like `Promise.all`. A branch that throws rejects it, and the run fails unless you catch.

See [Journal keys and fan-outs](../01-steps-and-replay.md#journal-keys-and-fan-outs).

## Variations

- **Two different tasks side by side.** `ctx.branch(name, fn)` runs one named branch:

```ts sample
import type { WorkflowContext } from '@spinajs/workflow';

export async function closePeriod(ctx: WorkflowContext<{ period: string }>, exportLedger: () => Promise<string>, archive: () => Promise<number>): Promise<[string, number]> {
  return Promise.all([
    ctx.branch('ledger', () => ctx.step('export-ledger', exportLedger)),
    ctx.branch('archive', () => ctx.step('archive-invoices', archive)),
  ]);
}
```

- **Your own limiter.** With `p-limit` or a hand-written pool, wrap each task in `` ctx.branch(`customer:${id}`, ...) ``, so every task has a branch of its own.
- **Per-item step names.** `` ctx.step(`send:${customerId}`, ...) `` also tells items apart without `ctx.all`, but every name goes onto tracing spans: build names from ids, never from personal data.

## Pitfalls

- **`Promise.all(items.map(...))` with a non-durable await first.** Such branches have no identity yet; a replay with other timing can swap results between items or fail the instance with `NonDeterminismError`. Use `ctx.all`.
- **A list read outside a step.** Items are matched to branches by index; a replay that reads a changed list matches results to the wrong customers. Read it in a step, or pass it in the input.
- **Very long lists.** Every step writes a journal row, and every activation replays the whole run. For thousands of items, start one instance per batch or per item instead.
- **Step results over 256 KiB.** `list-customers` returns its list as JSON and fails with `WorkflowStepResultTooLarge` above `workflow.maxStepResultBytes`. Return ids, not records.

## See also

- [Steps and replay](../01-steps-and-replay.md)
- [Run a multi-step process that survives restarts](01-run-a-process-that-survives-restarts.md)
- [Undo finished steps when a later step fails](03-undo-finished-steps.md)
