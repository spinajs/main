# @spinajs/message-bus

For editing this package. Behaviour and API: [docs/message-bus/README.md](../../docs/message-bus/README.md). A mistake here
leaves a revoked right or an old value in another process, without any error.

## Test

From `packages/message-bus`, one file or one test; none needs a live service:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

Each line of `src/bus.ts` that guards an order or an end has a test that fails without it. Keep it that way: a new
mechanism comes with such a test, and one that no test needs is deleted.

## Invariants

- **The message is sent before the listeners of this process are awaited, members included.** A cache that hangs would
  otherwise keep the message from the other processes.
- **Inside a transaction the listeners hear a message twice.** At once, because the change may be committed on another
  connection and the transaction in scope may roll back; after the commit, because a value read in between is old. In
  `publishThrough()` the caller names the connection of the change, so once, after its commit, is enough.
- **Whatever the bus starts runs in `DETACHED`.** The first publisher may be in a transaction or a request; a poll timer
  or a socket that keeps its context would use an ended transaction.
- **A listener gets its own first gap.** It may join long after the bus listens, with values from before.
- **The bus resolves synchronously.** An async injection would turn every service that injects it into a promise, so the
  transport is resolved on first use.
- **`MessageBusBootstrapper` creates the bus with the Configuration**, so the container disposes it after every server, and
  so a wrong `messageBus.transport` fails the start. It must not start the transport: that opens a connection in an
  application that never publishes, and the Orm is not there yet. Ending the bus on `di.dispose` instead would leave it
  running in tests: `container.restore()` does not emit that event.
- **Log through `logError()` only.** `@Logger` can throw, for example for a target that does not exist. In `ListenerSet` that
  would keep the message from the next listener, and after an async listener it would end the process.
- **After `dispose()` nothing starts:** no transport, no timer, no subscription; what answers late is left again.
  `publish()` rejects then. `publishThrough()` does not: the message belongs to a transaction that may still commit, and
  refusing it would let the write commit without telling anybody.

## Where a change reaches further

- **`BusEnvelope`** is what other processes read, also those that run an older version during a deployment. Add fields
  only as optional; never change the meaning of `origin` or `tags`.
