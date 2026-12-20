# Lifecycle listeners

A `WorkflowLifecycleListener` is told what happened to an instance and its steps: an audit trail, metrics or a
notification can follow a workflow without being part of it. Register one or more classes with `@Injectable`; the
engine resolves them on every event and tells them one after another, in registration order.

```ts sample
import { Injectable } from '@spinajs/di';
import { WorkflowLifecycleListener, type WorkflowLifecycleEvent } from '@spinajs/workflow';

@Injectable(WorkflowLifecycleListener)
export class FailedStepsCounter extends WorkflowLifecycleListener {
  public failed = 0;

  public on(event: WorkflowLifecycleEvent): Promise<void> {
    if (event.type === 'step.finished' && event.status === 'failed') this.failed++;
    return Promise.resolve();
  }
}
```

## Events

Every event carries `instance`: `{ id, workflow, version, tenant, traceParent }`, as the instance was when the event
was raised.

| Event | When | Extra fields |
| --- | --- | --- |
| `instance.started` | `start()` created the instance; a `start()` that found it under its id tells nothing | |
| `instance.signalled` | `signal()` accepted an event (not a duplicate `dedupKey`, not a finished instance, not a signer the pending wait refused) | `signal` |
| `instance.cancel-requested` | `cancel()` marked a running, sleeping or waiting instance | |
| `instance.retry-requested` | `retry()` reset a failed instance | |
| `step.finished` | a step, emit, sleep, wait or marker journaled its final outcome | `step`, `kind`, `status` (`succeeded`, `failed`), `attempt`, `durationMs`, `error` |
| `step.compensated` | a compensation journaled its final outcome | `step`, `status` (`succeeded`, `failed`) |
| `instance.finished` | the instance reached `completed`, `failed`, `compensated` or `cancelled` | `status`, `reason` (`timeout`, `compensation-failed`, … or null) |

Not told: a failed attempt that will be retried (only the final failure is), the pending row of a sleep or wait, a
step replayed from the journal, and the parked statuses (`running` with a backoff, `sleeping`, `waiting`,
`compensating`) the engine writes between activations.

## When and where

- **After the commit.** An event is told once its write committed: a transactional step after its transaction, a
  `start()`, `signal()`, `cancel()` or `retry()` inside your own transaction after that transaction commits. A rollback,
  or a COMMIT that fails, tells nothing.
- **At most once.** A crash between the commit and the listener loses the event; nothing tells it again. A listener
  that needs every step reads the journal (`WorkflowService.details()`).
- **Contexts.** The `instance.*` requests (`started`, `signalled`, `cancel-requested`, `retry-requested`) are told in
  the caller's async context, so a listener sees the caller's request store (principal, tenant, trace). Step events and
  `instance.finished` are told in the activation's context: the engine's worker, inside the instance's tenant scope
  when `@spinajs/tenancy/workflow` is loaded, with no caller principal.
- **Ordering.** Events of one activation are told in commit order; parallel transactional steps may be told in
  either order. The activation waits for its
  listeners, so a slow listener slows the workflow; a listener that throws is logged and changes nothing.
- Events are frozen: a listener cannot change them.
