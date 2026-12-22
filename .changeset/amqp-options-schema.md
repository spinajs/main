---
"@spinajs/queue-amqp-transport": patch
---

`AmqpQueueClient` checks its `queue.connections` entry, and an entry given to `DI.resolve(AmqpQueueClient, [entry])`, with a JSON schema on the class: a wrong type, a value out of range, an empty `host` or a missing `name` throws `InvalidConfiguration` before anything connects, text from environment variables is converted, `null` counts as absent for the optional keys without a default (`port`, `login`, `password`, `clientId`, the default channels) and is refused for the others, and an unknown key directly on the entry is logged. The constructor has no defaults any more: code that builds the client, or a subclass, with `new` passes the entry through `checkOptions()` from `@spinajs/configuration`. New exported types `IAmqpConnectionOptions` and `IAmqpClientOptions`.
