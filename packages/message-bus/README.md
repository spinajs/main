# `@spinajs/message-bus`

One bus that tells every process of an application that something changed.

- `MessageBus`: `publish(tags)` and `subscribe(listener, onGap)`.
- `publishThrough(channel, tags)`: sends the tags in the transaction of the change, so a rollback sends nothing.
- `BusMember`: a service that the bus starts before the first message this process publishes.
- `MessageTransport`: carries the messages. Without another one they stay in the process.
- `@spinajs/message-bus/testing`: several processes in one test.

Full documentation: [`docs/message-bus`](../../docs/message-bus/README.md).
