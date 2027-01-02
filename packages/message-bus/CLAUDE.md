# @spinajs/message-bus

For editing this package. Behaviour and API: [docs/message-bus/README.md](../../docs/message-bus/README.md). A mistake
here leaves a revoked right or an old value in another process, without any error.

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
- **The transport and the listening start in `DETACHED`.** The first user may be in a transaction or a request; a poll
  timer or a socket that keeps its context would use an ended transaction.
- **A listener gets its own first gap.** It may join long after the bus listens, with values from before.
- **The bus resolves synchronously.** An async injection would turn every service that injects it into a promise, so
  the transport is resolved on first use.
- **`MessageBusBootstrapper` creates the bus with the Configuration**, so the container disposes it after every
  server, and so a wrong `messageBus.transport` fails the start. It must not start the transport: that opens a
  connection in an application that never publishes, and the Orm is not there yet. Ending the bus on `di.dispose`
  instead would leave it running in tests: `container.restore()` does not emit that event.
- **After `dispose()` nothing starts:** no transport, no timer, no subscription; what answers late is left again.
  `publish()` rejects then. `publishThrough()` does not: the message belongs to a transaction that may still commit,
  and refusing it would let the write commit without telling anybody.

## Where a change reaches further

- **`BusEnvelope`** is what other processes read, also those that run an older version during a deployment. Add fields
  only as optional; never change the meaning of `origin` or `tags`.
- **`MessageTransport`** has subclasses in `cache-orm`, `cache-redis` and applications, which follow
  `docs/message-bus/02-transports.md`. Give a new member a default. Their class names are values of
  `messageBus.transport`.
- **When a listener hears a message or a gap**: `cache` and `tenancy-cache` rely on both deliveries of a transaction;
  `authz-cache` skips its own messages by `from`. These, `authn-token` and `authn-keys` rely on the first gap. Run
  `test/bus.test.ts` of the first three, `validation-cache-bus.test.ts` of `authn-token`, `key-cache-bus.test.ts` of
  `authn-keys` and `invalidation.test.ts` of `cache-orm`.
- **`src/testing`** is public: tests of the listening packages, the transport packages and applications use it.
