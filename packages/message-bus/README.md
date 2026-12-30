# `@spinajs/message-bus`

One bus that tells every process of an application that something changed.

- `MessageBus`: `publish(tags)` and `subscribe(listener, onGap)`.
- `MessageTransport`: carries the messages. Without another one they stay in the process.
- `@spinajs/message-bus/testing`: several processes in one test.

Full documentation: [`docs/message-bus`](../../docs/message-bus/README.md).
