# idempotency recipes

Task-first guides to `@spinajs/idempotency`: running an operation once per key outside HTTP, webhook deliveries, long operations under a lease, claims that roll back with a transaction, and the stores with their sweep.

| Recipe | Use it when |
| --- | --- |
| [Run an operation once per key](01-run-an-operation-once.md) | A job, command or handler must not repeat its side effect when it is called again |
| [Process each webhook delivery once](02-process-each-webhook-once.md) | A sender redelivers messages under its own ids, sometimes two at once |
| [Guard a long operation with its lease](03-guard-a-long-operation.md) | The work takes minutes, several replicas may start it, or a remote call can time out after it acted |
| [Roll the claim back with the work it guards](04-claim-inside-a-transaction.md) | The work is database writes only, and a crash must not let it run twice |
| [Choose where keys live and delete expired ones](05-choose-a-store-and-sweep.md) | You set up the store, move its table, schedule the sweep or extend a store |

For HTTP routes with an `Idempotency-Key` header, see [Make a create route safe to retry](../../http/recipes/07-make-create-safe-to-retry.md); for queue events, [Handle each event once](../../queue/recipes/06-handle-each-event-once.md).
