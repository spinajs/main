---
"@spinajs/workflow": minor
---

`ctx.emit(name, message)` publishes through the transactional outbox. The message gets a `MessageId` derived from the instance and the journal key, and the outbox row commits in the same transaction as the journal row, so a replay never writes a second outbox row. Delivery is at-least-once with duplicate suppression: the `MessageId` is the same on every delivery, and a consumer that deduplicates by it handles the event once. Without the outbox on the workflow connection, `ctx.emit` fails the instance with `WorkflowOutboxNotConfigured`. Set `workflow.outbox: 'required'` to fail the engine's boot instead. A message the relay gives up (`queue.outbox.maxAge`) is not emitted again by the workflow: its step has succeeded, and the outbox row waits for an operator. An emit attempt runs under a span `emit <name>`. `@spinajs/workflow` now loads `@spinajs/queue` at runtime, as `@spinajs/scheduler` does.
