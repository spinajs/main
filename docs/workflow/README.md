# @spinajs/workflow

Durable workflows on the application's own database. A workflow is a class whose `run(ctx)` is plain async
TypeScript. `ctx.step`, `ctx.sleep`, `ctx.waitForEvent` and `ctx.emit` are journaled, so `run` replays from the top
after every wake-up or crash and continues where it stopped. No extra cluster is needed: the tables live on the
connection `db.Aliases.workflow` names (default `default`).

| Page | What it covers |
| --- | --- |
| [Steps and replay](01-steps-and-replay.md) | `ctx.step`, transactional steps, retries, journal keys, fan-outs with `ctx.all`, non-determinism |
| [Timers and signals](02-timers-and-signals.md) | `sleep`, `sleepUntil`, `waitForEvent`, permissioned waits, markers |
| [Sagas](03-sagas.md) | `compensate`, the compensation pass, `CompensationContext` |
| [Versioning](04-versioning.md) | `@Workflow({ version })`, running old instances, doctor `WF001`–`WF007` |
| [Operations](05-operations.md) | Guarantees, the worker, configuration, `ctx.emit` and the outbox, tracing, health, errors, HTTP |
| [Lifecycle listeners](06-lifecycle-listeners.md) | `WorkflowLifecycleListener`: instance and step events, told after the commit, at most once |
| [Options and types](07-options-and-types.md) | Every field of the options of `@Workflow`, `ctx` and `WorkflowService`, and of the instance and step views |
| [Recipes](recipes/README.md) | Step-by-step guides: restart-proof processes, approvals with deadlines, sagas, fan-outs, exactly-once writes and events, repairs and new versions, tests with a fake clock |

## A first workflow

```ts sample
import { Workflow, WorkflowDefinition, type WorkflowContext } from '@spinajs/workflow';

interface Order { id: string; amount: number }

@Workflow('order')
export class OrderWorkflow extends WorkflowDefinition<Order, string> {
  public async run(ctx: WorkflowContext<Order>): Promise<string> {
    const charge = await ctx.step('charge', () => ({ chargeId: `ch-${ctx.input.id}` }), { compensate: async () => undefined });
    await ctx.sleep('1h', 'cool-off');
    const approval = await ctx.waitForEvent<{ ok: boolean }>('approved', { timeout: '3d', permission: 'orders:approve' });
    if (!approval?.payload.ok) ctx.fail('not approved');
    return charge.chargeId;
  }
}
```

Start it with `WorkflowService.start('order', input, { id })` (idempotent on `id`), signal it with
`WorkflowService.signal(id, 'approved', payload, { principal })`, and resolve `WorkflowWorker` on the replicas that
should run instances.
