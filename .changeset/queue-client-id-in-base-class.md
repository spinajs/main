---
"@spinajs/queue": major
"@spinajs/queue-amqp-transport": major
"@spinajs/queue-stomp-transport": major
---

The DI container builds `AmqpQueueClient` and `StompQueueClient` itself; the factories both packages registered are gone, with `defaultClientId()`. `ClientId` moved to `QueueClient`: `clientId` of the entry, else `<app.name>-<APP_ENV>-<name>`, read once from the configuration of the client's own container. Override `buildClientId()` to change it.

What an application has to do or know:

- **A subclass of `StompQueueClient` without a factory of its own that consumes a topic durably sets `clientId` to the connection `name` before the upgrade.** Its client id was `name` and becomes `<app.name>-<APP_ENV>-<name>`, and ActiveMQ keeps durable subscriptions under the client id: without the step the waiting messages stay in the old subscription. For AMQP only the connection name shown by the broker changes.
- `DI.resolve(AmqpQueueClient, [entry])` twice with one `name` gives the same client, where each call opened a connection before. The entry is no longer checked there: pass `checkOptions(AmqpQueueClient, entry)` of `@spinajs/configuration`. The same goes for `StompQueueClient`.
- The container disposes the client. A second `dispose()` returns the promise of the first.
- Child containers without `isolateSingletons` share one client for each `name`, with the entry that was resolved first. Before, each got its own.
- Your own factory registered with `DI.register(factory).as(StompQueueClient)` still works.
- `QUEUE_INSTANCE_ID` is read from the loaded configuration, so a value put into `process.env` after that is not seen.
- A `StompQueueClient` built with `new` needs a resolved `Configuration`, also when the entry sets `clientId`.
