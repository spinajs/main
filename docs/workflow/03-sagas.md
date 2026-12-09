# Sagas

`ctx.step(name, fn, { compensate })` registers `compensate(result, ctx)` once the step succeeds. When the run fails
(an error, `ctx.fail()`, the instance `timeout`), the instance goes `compensating` and the compensations run newest
first, in the order the steps' results committed. Concurrent branches unwind in the same order every time.
`cancel()` compensates only with `workflow.compensateOnCancel`.

- Each compensation is journaled once, as `compensate:<step key without kind>`, and retried under its step's policy;
  a backoff parks the instance `compensating`. Its effect is **at least once**: a crash after the body and before its
  row committed runs it again. Make compensations idempotent.
- A compensation receives a `CompensationContext` (`instanceId`, `workflow`, `version`, `input`, `signal`, `log`) and
  cannot run durable calls; calling the outer `ctx` inside it throws `WorkflowNestingError`. Journaled follow-up work
  belongs in a queue job or another instance.
- A compensation running longer than `workflow.compensationTimeout` (default 3 × `leaseTtl`) has its signal aborted
  and is retried; the engine does not wait for a body that ignores the signal.
- The engine finds the compensations by replaying `run()` with only recorded outcomes: every other call stays pending,
  a marker without a recorded value ends its branch, and code outside steps runs again, as on any replay. The pass
  undoes all journaled compensable steps or none: a replay that cannot reach one within
  `max(leaseTtl, shutdownGrace)` ends `compensation-failed`.
- The instance ends `compensated` (or `cancelled` after a cancel) with the original reason and error. Otherwise it
  ends `failed` with reason `compensation-failed` and the original failure in `error.details`; `retry()` resumes the
  pass. A run that failed with `non-determinism` is not compensated.

```ts sample
import { Workflow, WorkflowDefinition, type WorkflowContext } from '@spinajs/workflow';

@Workflow('trip')
export class TripWorkflow extends WorkflowDefinition<{ trip: string }, void> {
  public async run(ctx: WorkflowContext<{ trip: string }>): Promise<void> {
    await ctx.step('flight', () => 'F-1', { compensate: async (flight) => { void flight; } });
    await ctx.step('hotel', () => 'H-1', { compensate: async (hotel) => { void hotel; } });
    await ctx.step('car', () => { throw new Error('no cars'); });
  }
}
```

Here the car fails, so the hotel is cancelled, then the flight.
