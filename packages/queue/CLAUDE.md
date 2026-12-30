# @spinajs/queue

For editing this package. Behaviour and API: [docs/queue/README.md](../../docs/queue/README.md). Read
[11-delivery-contract](../../docs/queue/11-delivery-contract.md) before changing a failure rule and
[10-outbox](../../docs/queue/10-outbox.md) before changing the outbox. A mistake here loses messages or runs them twice.

## Test

From `packages/queue`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the `spec` glob in `.mocharc.json` is added and the whole suite runs in one process: outbox and
tracing files then fail through shared state, although each passes alone. Judge a failure by its file run alone.
`test/integration` and `migrations.mysql.test.ts` need a database.

## Invariants

- **A `QueueClient.emit()` promise resolves only when the broker holds the message.** `OutboxRelay.publishRow` marks the
  row as published on it.
- **Failure rules live in `decideDelivery` only.** A transport carries the decision out and never counts retries itself.
  A changed rule needs a case in `src/testing/conformance-delivery.ts`, which every transport runs.
- **A transport settles the original only after the broker confirmed the copy** (a retry or a dead letter). The other
  order loses the message when the send fails.
- **A crash (`isCrash`) is not a failure.** It is rethrown, never recorded, retried or acked.
- **Recognise errors by `Symbol.for` marker or by name, not only by `instanceof`** (`hooks.ts`, `redeliver.ts`,
  `delivery.ts`): a transport can load a second copy of this package.
- **Wrap every `JobModel` query of the consume path in `tracked()`** and every handler call in `runAroundHandle()`.
  Tenancy and authorization work through them; a bare query reads another scope.
- **`ConnectionLoop.lost()` counts only while the connection is up**: that is what keeps it at one redial for two close
  events, and allows a new one for a drop in the same turn as the reconnect. So a transport checks that the connection is
  still open and calls `up()` in one turn, with no `await` between: a close while it restores the subscriptions is not
  counted. It reports only the current connection, and its `redial` calls `up()` before it resolves.
- **Resolve hooks on every call** (`hook-runner.ts`), never once in `resolve()`: an app can register them later.
- **The final `success` update in `consume()` stays outside the `try`.** Inside it, a failed write would count as a
  failed attempt of a job that succeeded.
- **Statements on `queue_outbox` go through `OutboxStore`**, except in `forget.ts`, one at a time. What the relay writes
  under a claim is fenced by its `RowLease`; `purgePublished` and `deleteOutboxMessages()` (`forget.ts`) have no
  claim. The insert keeps `orIgnore()`.
- **Relay timers and nudges run in `inRootContext`**, or they inherit the emitter's transaction.
- **Outbox migration names use the `db.Connections` name**, never `default` or an alias: a changed name runs it again.
- **`modify()` on a `queue_jobs` column restates `NOT NULL` and the default**: MySQL drops what is left out.

## Where a change reaches further

- **`QueueHeaders`, `decideDelivery` or a `QueueClient` member**: the AMQP, SQS and STOMP transports,
  `MemoryQueueClient`, the conformance cases, and docs pages 04, 11 and 13.
- **`QueueSubscriptions` holds the subscribe and unsubscribe rules** of AMQP and SQS. STOMP still has a copy of its
  own: change that with it.
- **A `protected` member of a transport is extension API**: keep it in the member table of its "Extending" docs page.
- **A new abstract member on `QueueClient` or `QueueService`** also breaks the subclasses in `authz-queue`, `scheduler`,
  `upload` and applications. Give it a default.
- **A new fault point** is a new `FaultPointName` in `packages/durable/src/faults.ts`.
