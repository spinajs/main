# Options and types

The option objects you pass to a workflow and to `WorkflowService`, and the types they answer with. How each feature behaves is on its own page; this page is for looking up a field.

All times in answers are epoch milliseconds on the clock of the database. A duration is a string such as `'30s'` or `'7d'`, or a number of milliseconds where the type allows one.

## Declaring a workflow

### `WorkflowOptions`

The second argument of `@Workflow(name, options)`.

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `version` | `number` | `1` | Integer, at least 1. An instance stays on the version it started with ([Versioning](04-versioning.md)) |
| `retry` | `RetryPolicyOptions` | `workflow.retry` | Retry policy of the steps that have none of their own |
| `timeout` | `string` | none | Deadline of the whole instance, counted from its start. Past it, the instance fails with reason `timeout` |

### `RetryPolicyOptions`

From `@spinajs/durable`. A policy replaces the next one as a whole: the step's, else the one of `@Workflow`, else `workflow.retry`. A field you leave out takes the default below, not the value from the configuration.

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `attempts` | `number` | required | All attempts, the first included. Integer, at least 1 |
| `backoff` | `'fixed' \| 'exponential'` | `'exponential'` | `'fixed'` waits `delay` every time; `'exponential'` doubles it, with up to 10 % jitter |
| `delay` | `number \| string` | `'1s'` | Wait after the first failed attempt |
| `maxDelay` | `number \| string` | 5 minutes, or `delay` when that is longer | Longest exponential wait |
| `retryOn` | `(err: unknown) => boolean` | every error | `false` fails the step at once. A `NonRetryableError` is never retried |

## Inside `run()`

### `WorkflowStepOptions`

The third argument of `ctx.step(name, fn, options)`. `fn` gets `{ signal, attempt }`: an `AbortSignal` to pass to remote calls, and the number of this attempt, from 1.

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `retry` | `RetryPolicyOptions` | that of `@Workflow` | Retry policy of this step and of its compensation |
| `transactional` | `boolean` | `false` | `fn` and the journal row commit together ([Transactional steps](01-steps-and-replay.md#transactional-steps)) |
| `compensate` | `(result, ctx: CompensationContext) => Promise<void>` | none | Undoes the step when the workflow fails later ([Sagas](03-sagas.md)) |
| `persistResult` | `boolean` | `true` | `false` stores no result: a replay resolves `undefined` |

### `WaitForEventOptions`

The second argument of `ctx.waitForEvent(name, options)`. The first run records the options; a replay uses the recorded ones, whatever the code says by then.

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `timeout` | `string \| number` | none, waits without a limit | After it the wait resolves `undefined` |
| `permission` | `string` | none | Only a signal whose sender holds it is consumed ([Permissioned waits](02-timers-and-signals.md#permissioned-waits)) |
| `resource` | `Record<string, unknown>` | none | What the permission is checked on. JSON values only |

The wait resolves a `WorkflowEvent<T>`:

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | `string` | The signal's name |
| `payload` | `T` | What the sender passed, read back from JSON. The type is not checked: validate it when the sender is not your code |
| `principal` | `string`, optional | Who sent it, when the sender named somebody |
| `receivedAt` | `number` | When the signal was stored |

### `WorkflowAllOptions`

The third argument of `ctx.all(items, fn, options)`.

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `concurrency` | `number` | all items | How many branches run at a time. Integer, at least 1 |

### What a `catch` in `run()` can see

Besides `WorkflowStepFailed`, a durable call can throw three values that are not failures of your code. Throw them again.

- `WorkflowSuspended`: the activation parked, or `run()` has already settled. It is not an `Error`.
- `WorkflowTimeout`: the instance passed the `timeout` of its `@Workflow`.
- `WorkflowAborted`: the activation has to stop. Its `reason`, an `AbortReason`, says why:

| `reason` | Why |
| --- | --- |
| `lease-lost` | Another replica owns the instance now |
| `cancelled` | `cancel()` was called |
| `timeout` | The instance passed its `timeout` |
| `shutdown` | The process is stopping |
| `journal-failed` | A journal row could not be written; the instance replays later |
| `crashed` | This replica counts as dead for the instance; another one takes over when the lease expires |

## Calling `WorkflowService`

### `StartOptions`

The third argument of `start(workflow, input, options)`. It answers `{ id, created }`; `created` is `false` when the instance existed already.

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `id` | `string` | a random UUID | Makes the start idempotent: a second start with the same id creates nothing |
| `version` | `number` | the highest registered | Read only when `workflow` is a name. A class starts the version it declares |

### `SignalOptions` and `SignalResult`

The fourth argument of `signal(id, name, payload, options)`, and its answer.

| Field of `SignalOptions` | Type | Meaning |
| --- | --- | --- |
| `principal` | `string` | Who sends it, at most 200 characters. A permissioned wait checks it |
| `dedupKey` | `string` | A second signal with the same key is refused as `duplicate` |

| Field of `SignalResult` | Type | Meaning |
| --- | --- | --- |
| `accepted` | `boolean` | The signal was stored |
| `reason` | `'ended' \| 'duplicate' \| 'forbidden'` | Why it was not ([Signals](02-timers-and-signals.md#signals)) |

### `ListFilter`

The argument of `list(filter)`. The answer is ordered by `id`.

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `workflow` | `string` | all | Name of the workflow |
| `status` | `WorkflowStatus[]` | all | Any of these statuses |
| `limit` | `number` | `50` | Page size, 1 to 500 |
| `after` | `string` | none | The last `id` of the previous page |

### `WorkflowStatus`

`WORKFLOW_STATUSES` is the list of them, and `isWorkflowStatus(value)` narrows a string, for example a query parameter.

| Status | Finished | Meaning |
| --- | --- | --- |
| `running` | no | Runs now, is due, or waits out the backoff of a step (`wakeAt` is set) |
| `sleeping` | no | In a `sleep` until `wakeAt` |
| `waiting` | no | Waits for the signal `waitingFor` |
| `compensating` | no | Undoes its steps |
| `completed` | yes | `run()` returned; `result` holds the value |
| `failed` | yes | `reason` and `error` say why. `retry()` resumes it, unless the reason is `timeout` |
| `compensated` | yes | Failed, and every step with a `compensate` was undone |
| `cancelled` | yes | Ended by `cancel()` |

### `WorkflowInstanceView`

What `get()` and `list()` answer. `get()` answers `undefined` for an unknown id, and for an instance of a tenant the caller is not in.

| Field | Type | Meaning |
| --- | --- | --- |
| `id`, `workflow`, `version` | `string`, `string`, `number` | Which instance of which class |
| `status` | `WorkflowStatus` | See above |
| `reason` | `string \| null` | Why it ended or is ending: one of `WORKFLOW_ENGINE_REASONS`, or the text given to `cancel()`, cut at 64 characters |
| `input`, `result` | `unknown` | As stored in JSON |
| `error` | `SerializedError \| null` | `{ name, message, stack?, step?, details? }`; `step` is the step that failed |
| `wakeAt` | `number \| null` | When it goes on by itself: the end of a sleep, a backoff or a wait `timeout`, or the deadline of the instance when that comes first |
| `waitingFor` | `string \| null` | The signal it waits for; `*` when parallel waits have different names |
| `attempt` | `number` | How many activations have recorded an outcome. Not the attempts of a step |
| `cancelRequested` | `boolean` | `cancel()` was called |
| `createdAt`, `updatedAt` | `number` | |
| `finishedAt` | `number \| null` | `null` until it has finished |

`WORKFLOW_ENGINE_REASONS` holds `fail`, `timeout`, `non-determinism`, `error`, `compensation-failed` and `cancelled` ([Errors](05-operations.md#errors)).

### `WorkflowInstanceDetail`

What `details()` answers: a `WorkflowInstanceView` with two more fields.

| Field | Type | Meaning |
| --- | --- | --- |
| `steps` | `WorkflowStepView[]` | The journal, in the order of the calls: `{ seq, key, kind, status, attempt, error, startedAt, finishedAt }`. No step results |
| `pendingEvents` | `WorkflowEventView[]` | Signals stored and not consumed: `{ id, name, principal, receivedAt }`. No payloads |

| Field of a step | Values |
| --- | --- |
| `key` | `kind:name#n`, with `@<branch>` in a fan-out ([Journal keys](01-steps-and-replay.md#journal-keys-and-fan-outs)) |
| `kind` | `StepKind`: `step`, `sleep`, `wait`, `emit`, `marker` (`now`, `uuid`, `random`), `compensate` |
| `status` | `StepStatus`: `pending` (a sleep or a wait that goes on), `retrying` (failed, another attempt is due), `succeeded`, `failed` (for good) |

### `MissingVersion`

`health()` answers `{ missingVersions }`, a list of `{ workflow, version, instances }`: unfinished instances whose version no registered class declares.

## Example

### Retry the instances that an outage failed

Reads every failed instance of a workflow, page by page, and resumes those that failed on an error of a step. An instance past its `timeout` cannot be retried, and one that called `ctx.fail()` ended on purpose.

```ts sample
import { DI } from '@spinajs/di';
import { WorkflowNotRetryable, WorkflowService, type ListFilter } from '@spinajs/workflow';

const PAGE = 100;

export async function retryAfterOutage(workflow: string, since: number): Promise<string[]> {
  const service = await DI.resolve(WorkflowService);
  const filter: ListFilter = { workflow, status: ['failed'], limit: PAGE };
  const retried: string[] = [];

  for (;;) {
    const page = await service.list(filter);
    for (const instance of page) {
      if (instance.reason !== 'error' || (instance.finishedAt ?? 0) < since) continue;
      try {
        await service.retry(instance.id);
        retried.push(instance.id);
      } catch (err) {
        // somebody else retried it in the meantime
        if (!(err instanceof WorkflowNotRetryable)) throw err;
      }
    }
    if (page.length < PAGE) return retried;
    filter.after = page[page.length - 1].id;
  }
}
```

## Related

- [Operations](05-operations.md): configuration keys, errors and their HTTP status.
- [Lifecycle listeners](06-lifecycle-listeners.md): the fields of `WorkflowLifecycleEvent`.
- [`@spinajs/workflow-http`](../workflow-http/README.md): the same views over HTTP, without input, result and error details.
