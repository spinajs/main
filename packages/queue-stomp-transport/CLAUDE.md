# @spinajs/queue-stomp-transport

For editing this package. Behaviour and API:
[docs/queue-stomp-transport/README.md](../../docs/queue-stomp-transport/README.md); broker setup:
[ACTIVEMQ.md](ACTIVEMQ.md). It carries out the [delivery contract](../../docs/queue/11-delivery-contract.md) on
ActiveMQ: read [packages/queue/CLAUDE.md](../queue/CLAUDE.md) before changing a failure rule. A mistake here loses
messages, leaves a boot hanging, or prints the broker password.

## Test

From `packages/queue-stomp-transport`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`,
plus `--timeout 60000`: the first test pays for ts-node.

- **Never run `test:integration` or a file of `test/integration`.** It restarts the shared ActiveMQ container.
- For subscribe, emit and delivery use `FakeStompClient` in `stomp-transport.unit.test.ts` (seam `createClient()`),
  which also runs the conformance cases. For the connect path use `connectionOptions()` from `test/support`.
- "ends by itself" tests start a child process from `test/fixtures`; a timer or socket left open fails only those.

## Invariants

Connection (`stomp-connection.ts`):

- **stompjs neither reconnects nor times out here.** `resolve()` sets `reconnectDelay` and `connectionTimeout` of the
  built client to 0; `ReconnectPipeline` and `ConnectWatcher` replace them. Two loops would open two sockets with one
  client id, and ActiveMQ refuses the second.
- **Nothing may throw inside the connect loop of stompjs** (`webSocketFactory`, `beforeConnect`). Nobody awaits it, so
  `resolve()` would never settle. Wrap new code there as `guardSocket()` does.
- **An event of an old client or attempt must not touch the current one.** Compare `Attempt` and the client first ("a
  late close of a client whose boot failed does not touch the next resolve()").
- **Every reason that is logged or thrown goes through `reason()`**, with the secrets read at that moment, because a
  credential provider may have changed them. Never attach a raw websocket event as a cause: it holds the broker URL.

Delivery (`connection.ts`):

- **A NACK is not a redelivery.** ActiveMQ moves the message to its own dead-letter queue. To run it again, republish
  with `AMQ_SCHEDULED_DELAY` and ack after the receipt.
- **An event is never republished to a topic**: every subscriber would get it again. It needs the consumer queue of a
  virtual topic, and `assertSubscribable()` refuses a class with `onEventFailure: 'retry'` that has none.
- **An `emit()` waits in the publish pipeline, there is no buffer.** Hand `Loop.Signal` to every pipeline run, or a
  disposed client goes on retrying.
- **Work that settles a delivery is tracked in `Running`.** `dispose()` closes the connection when it is empty, so an ack
  or a copy outside it is lost.
- **`dispose()` sends no UNSUBSCRIBE while handlers run**: ActiveMQ would hand their unacked messages to another consumer.
- **`onConnected()` replays every subscription.** Work done once at subscribe time is gone after a reconnect.
- **A receipt that times out leaves no watcher behind**, or they pile up until the socket closes.

## Where a change reaches further

- **The client id `<app.name>-<APP_ENV>-<name>` and the subscription names key durable subscriptions on the broker.**
  A changed format leaves the old ones collecting messages with nobody reading them.
- **Broker behaviour** (scheduler, dead-letter strategy, virtual topics): `ACTIVEMQ.md` and
  `scripts/docker/activemq/activemq.xml`, the reference config, change with it.

## Old patterns

They break the rules of `using-di` and of the root guide. Do not copy or extend them: the
functions beside the class in `websocket.ts`; the cast to the private `_receiptWatchers` of stompjs in
`sendWithReceipt()`.
