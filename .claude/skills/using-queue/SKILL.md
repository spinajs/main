---
name: using-queue
description: Use when a package runs work in the background, emits or consumes an event or job, retries, delays, schedules or deduplicates work, sends a message with a database transaction, or tests such code.
---

# Queue, schedule or workflow from another package

For editing the queue itself, read `packages/queue/CLAUDE.md` instead. Do not write a polling loop, a timer or a retry
loop: one of these exists.

| Need | Mechanism | Page in `docs/` |
| --- | --- | --- |
| Tell others that something happened; any number of subscribers | `QueueEvent` with `@Event()`, handled in the `consume()` callback | `queue/recipes/02-broadcast-an-event.md` |
| One worker does the work; status, progress and result are tracked | `QueueJob` with `@Job()` and `execute()` | `queue/recipes/01-run-a-background-job.md` |
| The user who started a job sees its progress | `@spinajs/queue-http-progress`: installing it mounts `GET /jobs/v1/:jobId/status` | `queue-http-progress/recipes/01-show-job-progress-in-the-browser.md` |
| Message and database change commit together | Same `emit()` inside the transaction, with `queue.outbox.enabled` | `queue/recipes/05-emit-with-your-transaction.md` |
| Run once, later | `ScheduleDelay` on the message; check the limits of the transport | `queue/01-events-and-jobs.md` |
| Retry after a failure | `maxRetries` and `backoff` of the route; `RedeliverLater` when the handler knows the delay | `queue/recipes/03-retry-and-dead-letter.md` |
| Stop retrying | Throw `NonRetryableError` of `@spinajs/durable` | `queue/03-job-tracking.md` |
| Handle each event once per subscriber | `queue.deduplicateEvents` and a `subscriptionId` | `queue/recipes/06-handle-each-event-once.md` |
| Tenant, user or trace around every handler | `QueueMessageHook` | `queue/06-message-hooks.md` |
| Repeat on a cron or an interval; run on one replica | `ScheduledTask` of `@spinajs/scheduler`; `ScheduleCron` on a job needs a broker with a scheduler and keeps one row for all runs | `scheduler/recipes/README.md` |
| Several steps, long waits, signals, undo | `@spinajs/workflow` | `workflow/README.md` |
| Only a lease, a backoff or a journal in your own table | `@spinajs/durable` | `durable/README.md` |
| Test without a broker | `MemoryQueueClient` in deferred mode, with `FakeClock` | `queue/recipes/08-test-without-a-broker.md` |

The app picks the broker, and a delay, a schedule or an order does not work the same on each. Say in the docs of your
package what its messages need:

| Transport | Broker | Limits of the message |
| --- | --- | --- |
| `queue-amqp-transport` | RabbitMQ | No `ScheduleDelay`, `SchedulePeriod`, `ScheduleRepeat` or `ScheduleCron`: delivered at once, with a warning |
| `queue-sqs-transport` | Amazon SQS | `ScheduleDelay` on standard queues only, no other schedule. A `.fifo` queue needs `groupBy` on the route. No topics: a queue URL gives each event to one consumer, so route it to one queue per subscriber |
| `queue-stomp-transport` | ActiveMQ, others over STOMP | Schedules need `schedulerSupport="true"` on ActiveMQ Classic, otherwise delivered at once |

## Rules

- A handler can run twice, also at the same time: after a crash, a lost ack or a failed row write. Make the effect
  idempotent: a unique key, a conditional update, or the `JobId` as the idempotency key of the remote call.
- Messages are not ordered and a handler has no timeout. Put a time limit on remote calls inside it.
- Failed events are dropped by default. Set `onEventFailure: 'retry'` on the route when one must not be lost.
- Send ids, not entities: fields travel as JSON, so a `DateTime` or a model arrives as plain data unless `hydrate()`
  restores it. Load the current row in the handler.
- Emit a job with the static `MyJob.emit({ ... })`. A job is persistent by default; an event is lost at a broker restart
  unless you set `Persistent: true`.
- Create a new message for each emit. A reused instance keeps its `MessageId` and `JobId`, so it can be
  skipped as a duplicate.
- Without the outbox, `emit()` inside a transaction publishes before the commit, also when it rolls back.
- The default connection is `black-hole`: it drops every message without an error. A package leaves routing to the app.
- Consuming jobs needs an ORM connection or alias named `queue` for `queue_jobs`; emitting does not.
- The status route answers 404 until a worker has picked the job up, so the client retries. It shows a job to the user who
  emitted it: emit inside the signed-in request, with `@spinajs/authz-queue` and `@spinajs/authz-queue/jobs` imported.
- What `execute()` returns, and the message of an error it throws, are shown there: no secrets in either.
- A workflow's `run()` starts from the top after every wait: side effects go in `ctx.step`, parallel branches in
  `ctx.all`. Read `workflow/01-steps-and-replay.md` before you write one.
