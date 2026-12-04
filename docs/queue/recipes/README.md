# queue recipes

Task-first guides to `@spinajs/queue`: background jobs with progress, events with several listeners, retries and dead letters, routing across brokers, the transactional outbox, event deduplication, context carried into handlers, and tests without a broker.

| Recipe | Use it when |
| --- | --- |
| [Run a background job and track its progress](01-run-a-background-job.md) | A request starts slow work and the user polls for its progress and result |
| [Notify several services with one event](02-broadcast-an-event.md) | Several services react to one fact, and the emitter must not know them |
| [Retry failed jobs and dead-letter the rest](03-retry-and-dead-letter.md) | A job fails now and then, some failures are final, and someone must hear when it gives up |
| [Send each message to the right broker and channel](04-route-messages.md) | Message types need their own channels or brokers, or a package's events should go nowhere |
| [Send a message only when your transaction commits](05-emit-with-your-transaction.md) | A message announces a database change and must neither be lost nor sent for a rollback |
| [Handle each event once](06-handle-each-event-once.md) | A handler's effect must not repeat when the broker delivers an event twice |
| [Carry request context into job and event handlers](07-carry-context-into-handlers.md) | Handlers need the correlation id, locale or identity of the request that emitted |
| [Test jobs and events without a broker](08-test-without-a-broker.md) | Tests must prove runs, retries and dead letters without a broker |
