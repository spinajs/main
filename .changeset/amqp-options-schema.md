---
"@spinajs/queue-amqp-transport": patch
---

`AmqpQueueClient` checks its `queue.connections` entry with a JSON schema on the class: a wrong type, a value out of range, an empty `host` or a missing `name` throws `InvalidConfiguration` before anything connects, text from environment variables is converted, `null` counts as absent, and an unknown key directly on the entry is logged. The constructor has no defaults any more: code that builds the client, or a subclass, with `new` or `DI.resolve()` passes the entry through `checkOptions()` from `@spinajs/configuration`. New exported types `IAmqpConnectionOptions` and `IAmqpClientOptions`.
