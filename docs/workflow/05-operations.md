# Operations

## Guarantees

| What | Guarantee |
| --- | --- |
| `ctx.step` | **at least once**: a crash before the journal row committed runs the body again |
| `ctx.step(..., { transactional: true })` | **exactly once** for ORM writes on the workflow connection: the body's writes and the journal row commit together |
| `ctx.emit` | **at-least-once with duplicate suppression**. The outbox row commits exactly once with the journal row, and the relay publishes it at least once, always with the same `MessageId`, provided it can publish within `queue.outbox.maxAge` (default 24 h). After that the row is `dead`: the workflow has gone on and does not emit again, and the message waits for an operator. A consumer sees a duplicate unless it suppresses it by that id: `queue.deduplicateEvents` does this for a subscription with a `subscriptionId`, and it is **off by default** in 4.x ([event deduplication](../queue/12-event-deduplication.md)). A job takes the `MessageId` as its `JobId` when it has none, so `queue.deduplicate` (on by default) skips a delivery of a job that already ended |
| journal keys | per branch, for sibling calls made in one synchronous turn and for `ctx.all` / `ctx.branch`. **Not** told apart: branches that await non-durable work before their first durable call, tasks of a concurrency limiter, branches wrapped in `AsyncResource.runInAsyncScope` or `bind`, branches that all await one durable promise, and the code after a `Promise.race`. There a replay with other timing either swaps results silently or fails the instance with `non-determinism`, which is not compensated ([what to write instead](01-steps-and-replay.md#when-branches-share-one-count)) |
| compensations | each journaled once, newest first; effects at least once |
| `sleep`, `waitForEvent` | a wake time and a consumed signal are journaled once and replayed |
| instances | one replica runs an instance at a time (fenced row lease); a lost lease stops the activation's writes |

## Running the engine

List the folders that hold your `@Workflow` classes in `system.dirs.workflows`: `WorkflowRegistry` imports their
files when it resolves, so the classes register, and the build scans the same folders. Resolve `WorkflowWorker` on
every replica that should run instances; the loop does not start otherwise. Each tick claims due instances into the free
slots of the replica: it runs at most `workflow.concurrency` at once (1 on SQLite), and a long step holds only its own
slot. A crashed replica's instances are taken over when their lease (`workflow.leaseTtl`) expires.

| Key | Default | What |
| --- | --- | --- |
| `workflow.enabled` | `true` | the worker loop runs |
| `workflow.tick` | `1000` | ms between ticks, at least 50 |
| `workflow.concurrency` | `10` | activations per replica, at least 1 |
| `workflow.leaseTtl` | `60000` | ms a claim holds without a heartbeat, at least 3000 |
| `workflow.shutdownGrace` | `30000` | ms `dispose()` waits for activations |
| `workflow.maxStepResultBytes` | `262144` | largest journaled step result, and largest result of `run()` |
| `workflow.compensateOnCancel` | `false` | a cancel compensates |
| `workflow.compensationTimeout` | `180000` | ms a compensation may run before it is aborted and retried |
| `workflow.retry.attempts` | `3` | attempts of a step, the first included |
| `workflow.retry.backoff` | `'exponential'` | or `'fixed'` |
| `workflow.retry.delay` | `'1s'` | first backoff: ms or a duration such as `'30s'` |
| `workflow.retry.maxDelay` | `'5m'` | longest exponential backoff |
| `workflow.outbox` | `'when-used'` | `'required'`: the engine refuses to boot without the outbox |
| `system.dirs.workflows` | `[]` | folders whose files are imported for their `@Workflow` classes |
| `db.Aliases.workflow` | `'default'` | the connection of the workflow tables |

## `ctx.emit` and the outbox

`ctx.emit(name, message)` is a transactional step that hands the message to `QueueService.emit()`. Turn on the
outbox for the workflow connection:

```ts sample
export default {
  queue: { outbox: { enabled: true, connections: ['default'] } },
  db: { Aliases: { workflow: 'default' } },
};
```

`queue.outbox.connections` defaults to `['default']`; it may name the workflow connection by its own name or by an
alias, because the engine compares the connections themselves. Without the outbox on that connection, `ctx.emit`
fails the instance with `WorkflowOutboxNotConfigured`, or the boot fails under `workflow.outbox: 'required'`. The
published message carries a `MessageId` derived from the instance and the key (one the caller set is replaced; the
object you hand to `ctx.emit` is not changed), so a retried emit carries the same id. `ctx.emit` is available wherever
the outbox is; see the [outbox docs](../queue/10-outbox.md#supported-databases) for the databases it supports. With
the outbox enabled, a name in `queue.outbox.connections` that is no ORM connection fails the boot: the Orm refuses it
first, and the engine checks it again ([what happens at boot](../queue/10-outbox.md#what-happens-at-boot)).

A replay never emits again: the journal row of an emit is the proof that its outbox row was written. So when the
relay gives a row up (`dead`, after `queue.outbox.maxAge`), nothing in the workflow retries it. Watch for dead rows
and re-drive them ([outbox docs](../queue/10-outbox.md)).

`OutboxMessageIdConflict` from `ctx.emit` means the outbox already holds a dead row, or another message, under the
id this emit derives. The engine cannot cause that: it follows journal rows deleted by hand, or an instance id
started again after its rows were removed while the outbox still held its messages. The step is retried under its
policy and then fails the instance, which compensates. An instance id started again after its outbox rows are gone
derives the same ids: a consumer that still remembers them (`queue.deduplicateEvents`) drops those messages, so do not
reuse instance ids.

Emit through `ctx.emit`, not through `QueueService.emit()` inside a step. In a `transactional` step the queue sees
the step's transaction: it writes an outbox row when the outbox covers the workflow connection, and throws
`OutboxConnectionNotCovered` when the outbox is on but covers another connection. In a plain step it publishes at
once, and a crash before the journal row commits publishes again under a new `MessageId`.

## Log lines

Every line logged during an activation carries `instanceId`, `workflow` and `version` as fields: `ctx.log`, the log of a
compensation, the engine's own lines and those of any service a step calls. The fields come from the
[log context](../log/12-async-context-and-tracing.md), so filter by them and leave the id out of the text. `ctx.log`
writes to the logger `WORKFLOW`. Wrap a listener or callback that something outside the activation calls in
`LogContext.bind()`. Code of `run()` outside a step runs again on every replay, and so do its log lines.

## Tracing

Activations and step attempts run under OpenTelemetry spans on the provider `@spinajs/tracing` owns.

- **Activations.** Each activation (one claim of an instance by the engine) runs under a root span `workflow <name>`
  (kind INTERNAL): it runs on the engine loop, long after `start()` returned, so it starts a trace of its own. It
  carries `spina.workflow.name`, `spina.workflow.instance_id` and `spina.workflow.version`.
- **The link to the start.** `start()` keeps the `traceparent` of the span it ran in in `__workflow.TraceParent`, and
  every activation of the instance links to it. An instance started outside a span, or while tracing was disabled,
  keeps `null` and its activations have no link; so does a malformed stored value, which never fails an activation.
  The link holds only the span context of the start (trace id, span id, trace flags).
- **Steps.** Each step attempt whose body runs gets a child span `step <name>` with `spina.workflow.step` and
  `spina.workflow.step_attempt`; a retry is a new span in a later activation, with the next attempt number. A step
  answered from the journal on a replay gets no span. An attempt of `ctx.emit` gets a span `emit <name>` with the same
  attributes, and the queue's `create <Name>` span runs under it. Sleeps, waits, markers and compensations get no
  span of their own; compensations run inside the activation span.
- **What marks a span.** A step attempt that throws (its body, a result over `maxStepResultBytes`, a journal write
  that fails, an abort the body observes) sets `error.type` to the error's class name and an ERROR status with that
  name as its message. An activation that ends the instance `failed` (an error, `ctx.fail()`, the instance timeout,
  non-determinism, `compensation-failed`) sets an ERROR status with the fixed word `failed`; an activation that
  throws inside the engine (a crashed replica, a database error) records the error's class like a step. Every other
  activation stays UNSET: one that parks, completes, ends `compensated` or `cancelled`, and one that is abandoned
  (lost lease, failed journal write, shutdown), because none of them ends the instance failed; an abandoned
  activation replays later.
- **No message reaches a span.** Error messages, input, step results and events never go onto a span. The error's
  text is in the instance's `Error` and in the step's journal row.
- **Names go onto spans verbatim.** The workflow name is in the activation span's name and attributes, a step name in
  the step span's. A per-item step name (`save:${id}`) puts that id on a span: build step names from identifiers,
  never from personal data or secrets.
- **A step whose body never settles** after an abort and the grace period leaves its `step` span open: it is never
  ended and never exported, while the activation span above it ends.

## Operating instances

`WorkflowService.list`, `get`, `details`, `cancel` and `retry` serve operators. `@spinajs/workflow-http` exposes them
over HTTP ([docs](../workflow-http/README.md)); there the input, the result and error details of an instance need
`workflow:read-payload`. `retry()` resumes a failed instance from its failed step, or a `compensation-failed` one
from its failed compensation; it refuses an instance that is not failed or that passed its deadline with
`WorkflowNotRetryable`. `WorkflowService.health()` lists the `workflow#version` pairs that unfinished instances use
and no registered class declares ([Versioning](04-versioning.md)).

`list({ workflow?, status?, after?, limit? })` pages by id, 50 instances by default and at most 500. It may read a
[replica](../orm/24-read-replicas.md), so it can lag behind; `get()` and `details()` read the primary.

## Errors

What `WorkflowService` throws. Each error extends the class of `@spinajs/exceptions` that fits, so a controller that lets
it through answers with the status in the table ([domain exceptions](../exceptions/02-domain-exceptions.md)):

| Error | HTTP | When |
| --- | --- | --- |
| `WorkflowNotRegistered` | 400 | `start()` of a name, version or class this process has not loaded |
| `WorkflowIdConflict` | 409 | `start()` under an id that an instance of another workflow has |
| `WorkflowStartConflict` | 409 | `start()` in a transaction whose snapshot cannot see an instance another process has just started under the id; start again in a new transaction |
| `WorkflowNotFound` | 404 | `signal()`, `cancel()` or `retry()` of an unknown id |
| `WorkflowNotRetryable` | 409 | `retry()` of an instance that did not fail, or that failed on its `timeout` |
| `InvalidArgument` | 400 | an input or a payload JSON cannot represent, or an id, signal name, `dedupKey` or `principal` out of its limits |

An instance id, a `dedupKey` and the names of workflows, steps and signals have 1 to 128 characters, no whitespace at
either end and no control characters; a signal name also has no `#` or `*`. A `principal` has at most 200 characters.

`DuplicateWorkflowDefinition` fails `start()` and the boot of the worker when two classes declare one name and version.
`InvalidArgument` fails both when two different `@Workflow` classes have one class name, also under different versions; see
[Versioning](04-versioning.md).
Inside `run()`, a durable call rejects with `WorkflowAborted` once the activation has lost its lease, was cancelled or
shuts down. Let it through: the instance goes on elsewhere, or ends as it was asked to.

The `error.name` of a failed instance is the class name of what `run()` threw (that of the step's own error for a failed
step), or one the engine writes:

| `error.name` | `reason` | When |
| --- | --- | --- |
| `WorkflowFailure` | `fail` | `ctx.fail()` |
| `WorkflowTimeout` | `timeout` | the instance passed the `timeout` of its `@Workflow` |
| `NonDeterminismError` | `non-determinism` | the code no longer matches the journal ([Determinism](01-steps-and-replay.md#determinism)) |
| `WorkflowResultInvalid` | `error` | `run()` returned a value JSON cannot represent, or one over `workflow.maxStepResultBytes` |
| `WorkflowCompensationTimeout` | `compensation-failed` | the last attempt of a compensation passed `workflow.compensationTimeout` |
| `WorkflowCompensationIncomplete` | `compensation-failed` | the replay did not reach every step to undo, so none was undone |

## Tenants

Every instance records in `__workflow.Tenant` the tenant it was started in, or none. The `WorkflowTenancy` port names
that tenant at `start()`, decides who may read, signal, cancel or retry an instance, and wraps every activation; the
default `NoWorkflowTenancy` records no tenant and leaves every instance that has one to a process that can enter it.
`import '@spinajs/tenancy/workflow'` installs the tenant-aware port ([Workflow instances in a tenant](../tenancy/10-workflow.md)).

`purge(tenant)` of the injectable `WorkflowTenantRows` deletes every instance of one tenant, running and claimed ones included, with its
steps and events, and answers how many instances it removed. A worker that held one of them loses its fenced writes.
A tenant's deletion calls it through the data part that `@spinajs/tenancy/workflow` registers.
