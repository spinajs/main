# @spinajs/queue-sqs-transport

For editing this package. Behaviour and API:
[docs/queue-sqs-transport/README.md](../../docs/queue-sqs-transport/README.md). It carries out the [delivery
contract](../../docs/queue/11-delivery-contract.md) on SQS, where AWS counts receives and may dead-letter on its own:
read [packages/queue/CLAUDE.md](../queue/CLAUDE.md) before changing a failure rule. A mistake here loses messages, or
lets AWS dead-letter them without their headers.

## Test

From `packages/queue-sqs-transport`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`,
plus `--timeout 60000`: the first test pays for ts-node.

- `test/integration` needs LocalStack at `SQS_ENDPOINT` (default `http://localhost:4566`, see
  `test/docker-compose.yml`). Leave it out unless you started LocalStack yourself.
- `recordingClient()` from `test/support/recording-client.ts` replaces the clock and the AWS seams: use it to check what
  the transport sends. **Its `pollLoop()` does nothing.**
- `fakedClient()` from `test/support/fake-sqs.ts` keeps the whole client and puts an in-memory SQS behind `SQSClient.send`.
  `sqs-poll-loop.unit.test.ts` runs the conformance cases and the shutdown tests on it: use it for a change to the poll
  loop, a failure rule or `dispose()`. It has no order inside a FIFO group and no redrive policy.
- The backoff after a failed receive has its test in `sqs-options.unit.test.ts`.

## Invariants

- **Every AWS call except the receive goes through `sendMessage`, `deleteMessage`, `changeVisibility` or
  `redrivePolicyOf`.** Tests and subclasses replace these; a direct `Sqs.send()` escapes both.
- **On FIFO the receive count is the attempt counter**, and AWS dead-letters by the same count. `checkFifoRedrive()`
  and `withinReceiveLimit()` (`maxReceiveCount - 2`) keep the transport one receive ahead of AWS.
- **A FIFO dead letter gets the id `<id>:dead`.** With the id of the original, SQS drops it as a duplicate for 5
  minutes and still answers with success.
- **Nothing is awaited between `Subscriptions.add()` and the start of the loops, or between `remove()` and `stop()`.** The
  redrive check comes before `add()`: two overlapping `subscribe()` calls would otherwise both pass.
- **A poll loop starts through `Loops.defer()`.** `dispose()` waits for `Loops`, up to `shutdownTimeout`: a handler outside
  it is not waited for, and the process can exit before its delete.
- **`redrive` mode carries out no decision**, not even for a body that does not parse: the redrive policy owns the
  message.
- **`x-spinajs-not-before` comes from the transport only**, never from message headers, and is ignored past the timer
  limit. A value a producer chose could re-send the message every 15 minutes without end.
- **Attributes are cut to 10 names and 8192 bytes; what does not fit is only in the body.** Standard headers go first,
  because a dead letter keeps the received body unchanged and has its `x-error` and `x-retry-count` only there.

## Where a change reaches further

- **Attribute names and `NOT_BEFORE_ATTRIBUTE` are a wire format.** Messages in flight and older consumers read them.
- **A new option** goes in `connection.schema.ts`, `ISqsConnectionOptions` and the table in
  `docs/queue-sqs-transport/01-sqs-connection.md`; one with a default also in `CheckedSqsOptions`.
- **A new AWS call** needs an IAM permission: add it to `docs/queue-sqs-transport`, as with `sqs:GetQueueAttributes`,
  and keep working without it where that is safe.

## Old patterns

They break the main rule. Do not copy or extend them: `RetryMode` with `readRetryMode()`, a copy of a checked option
with a default of its own; the `as CheckedSqsOptions` casts instead of a declared `Options` type; the hand-made
backoff in `pollLoop()` and `backoffSleep()`.
