# @spinajs/queue-amqp-transport

For editing this package. Behaviour and API:
[docs/queue-amqp-transport/README.md](../../docs/queue-amqp-transport/README.md). It carries out the
[delivery contract](../../docs/queue/11-delivery-contract.md): read [packages/queue/CLAUDE.md](../queue/CLAUDE.md)
before changing a failure rule. A mistake loses messages silently or runs a job twice.

## Test

From `packages/queue-amqp-transport`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`,
plus `--timeout 60000`: the first test pays for ts-node.

- `test/integration` needs a live RabbitMQ (`AMQP_HOST`, `AMQP_PORT`); leave it out. Everything else runs without one.
- For channel and delivery behaviour use the fake broker in `amqp-transport.unit.test.ts`: it overrides
  `createConnection()` and also runs the conformance cases ("amqp (fake broker)"). For what happens while dialling use
  the TCP stand-in in `test/support/fake-broker.ts`.
- Build options with `clientOptions()` from `test/support`: the client has no defaults, only the schema has.
- The fake broker accepts any redeclaration. A changed queue argument passes here and fails on a real broker.

## Invariants

- **Never nack without requeue.** Work queues have no dead-letter exchange, so RabbitMQ drops the message. A copy the
  broker refused is held and requeued through `requeueLater()`.
- **A redelivery whose copy was refused replays the stored decision, not the handler** (`RefusedCopies`).
  The attempt is already on the job row, so a second run would use up retries that never happened
  (`refused-retry-job-row.test.ts`). The key holds the queue name: a topic hands one message id to every subscriber.
- **Settle on the channel that delivered**, passed along as `consumeChannel`. Delivery tags count per channel, so
  after a reconnect `this.ConsumeChannel` would settle another message.
- **Work that settles a delivery is tracked in `Running`.** `dispose()` closes the channels when it is empty, so an ack or
  a copy outside it is lost.
- **A new channel goes through `watchChannel()`, a new connection gets an `error` listener**, also one that is closed
  at once. An unheard amqplib `error` event ends the process.
- **Refuse a bad subscription before it is stored, and drop one whose consumer did not start.** Every reconnect starts
  the stored ones, so one the broker refuses turns into an endless reconnect loop.
- **`replaySubscriptions()` begins every start in the tick that sets `Connected`.** `subscribe()` starts what has no
  start yet, so a start that begins later runs twice and leaves a second consumer.
- **`Loop.up()` comes last in `connect()`, after the replay.** Before it the loop ignores a drop, so `connect()` checks
  that the connection is still open after its last `await` and calls `up()` in the same turn. An `await` between the two
  can leave a dead connection marked as up, and nothing dials again.
- **Only the current connection may report a drop.** A late `close` of the old one would start a second dial beside a live
  connection.
- **`redial()` waits before the first dial.** A delivery that breaks its channel each time would reconnect in a tight loop.
- **An `emit()` waits in the publish pipeline, there is no buffer.** Hand `Loop.Signal` to every pipeline run, or a
  disposed client goes on retrying.
- **`buildEmitPipeline()` runs from a field initializer.** Read `this.Options` only; subclass fields are unset.
- **A host is checked before it is dialled, and errors go through `loggableConnectError()` / `LoggableBroker`.** A URL
  that does not parse would reach the DNS resolver and the log with its password.

## Where a change reaches further

- **Queue and exchange names or arguments are stored on the broker.** A changed argument is `PRECONDITION_FAILED` on
  every existing queue, then a reconnect loop. Treat it as breaking, `<queue>.retry.<delay>` queues included.

## Old patterns

They break the rules of `using-di` and the main rule. Do not copy or extend them: the loose functions about the broker
address at the top of `connection.ts`.
