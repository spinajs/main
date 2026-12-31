# Publish and listen

`MessageBus` is a singleton. Inject it, publish tags after a change, and subscribe where a process keeps something that a change makes old.

## How it works

1. `publish(tags)` calls the listeners of this process, the first time after the [members](#services-that-must-hear-the-first-message) started.
2. It sends the tags to the other processes through the [transport](02-transports.md). It does not wait for the listeners first, so a slow one does not hold the message back.
3. It resolves when both are done: the transport took the message and the listeners of this process settled.
4. In every other process the bus calls the listeners with the same tags. A process never hears its own message a second time from the transport.

| Call | What it does |
| --- | --- |
| `publish(tags, options?)` | Sends the tags. Rejects when the transport refuses, and after the bus is disposed |
| `publishThrough(channel, tags)` | Sends the tags on the connection that made the change, a `BusChannel`. Rejects when it refuses. Works after the bus is disposed too. See [Transactions](#transactions) |
| `subscribe(listener, onGap)` | Returns the function that ends the subscription |
| `transport()` | The `MessageTransport` in use |

| Option of `publish` | Meaning |
| --- | --- |
| `from` | An object that names the publisher. Listeners of this process get it as `message.from`; it never leaves the process |

## Gaps

`onGap` tells one listener that it may have missed messages. Drop everything that a message could have changed. It runs:

- once, as soon as the listener is sure to hear the other processes. This is right after `subscribe` when the bus listens already;
- each time the transport reports a break, for example after a reconnect.

When the transport cannot listen, the bus logs the error and tries again every 5 seconds until the container is disposed.

## Transactions

A database transport stores the message in the transaction in scope, so the other processes hear it after the commit, and not at all after a rollback. The listeners of this process then hear it **twice**: at once, and again after the commit. The second time removes what was read in between and is old after the commit.

`RedisMessageTransport` and `InProcessTransport` know no transaction: `publish` delivers once and at once, and a rollback does not take the message back. Call `publish` after the commit there.

When the transaction is on another connection than the one of the transport, publish with `publishThrough(channel, tags)`. The message is stored on that connection, and the listeners of this process hear it once, after the commit. A rollback leaves nothing. `@spinajs/cache-orm` sends every write of a cacheable model this way, with [`DbMessageTransport.on(driver)`](../cache-orm/03-tag-log.md#messages-of-the-message-bus).

A listener must accept the same message twice. Work that must happen once, such as sending an e-mail, belongs in [`@spinajs/queue`](../queue/README.md).

## The end of the application

The bus is created with the configuration, before every other service, and the container [disposes the latest resolved service first](../di/10-service-lifecycle.md#important-behaviour). A request that a server finishes during the shutdown can therefore still publish. The creation opens no connection. Not covered:

- What the transport needs must also live longer than the server. Resolve the `Orm` or the Redis connection before it. Else `publish` rejects.
- A listener that was resolved after the server is disposed before it and does not hear these messages. The other processes do.
- In an application that does not run the bootstrappers, or in a child container of its own, the bus is created at its first use. When that is after the server, the bus ends first, and `publish` rejects. `publishThrough` still works, so with `DbMessageTransport` a write of a cacheable model still reaches the other processes. With another transport it is dropped here only.

## Services that must hear the first message

A process may publish without using the service that has to hear it, such as a command-line tool that changes a price and never reads one. Extend `BusMember` and register it under that key: the bus starts every member before it delivers the first message that this process publishes.

```ts sample
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { BusMember, MessageBus } from '@spinajs/message-bus';

export abstract class SharedPriceStore {
  public abstract remove(tags: readonly string[]): Promise<void>;
}

@Singleton()
@Injectable(BusMember)
export class SharedPrices extends BusMember {
  @Autoinject(MessageBus)
  protected Bus: MessageBus;

  @Autoinject(SharedPriceStore)
  protected Store: SharedPriceStore;

  public override async resolve(): Promise<void> {
    // The store is shared by all processes, so a gap leaves nothing old in it.
    this.Bus.subscribe(({ tags }) => this.Store.remove(tags), () => undefined);
    await super.resolve();
  }
}
```

- A member that does not start is logged, and tried again with the next message.
- The members start together. While one fails or hangs, the others may miss the messages published meanwhile.
- A member must not publish while it starts: `publish` waits for the members.

## Important behaviour

- **All tags go to all listeners.** Start your tags with a prefix of your own and ignore the others.
- **`publish` waits for the listeners of this process,** so what they keep is up to date when it resolves. A listener that never settles keeps `publish` waiting. Inside a transaction it also keeps the transaction open.
- **A listener that fails is logged** and does not stop the others.
- **A refused message is not sent again.** `publish` rejects, and the metric `messageBus.publishFailed` counts it. The caller decides: a price change can go on, because the old price ends with its time to live.
- **Publish after the change is committed,** or inside its transaction on the connection of the transport. With an open transaction on another connection, a process can read the old value again before the commit.
- **Each application has its own bus.** A plain child container shares the bus of its parent. Two applications in one process, [each in a container of its own](../testing/recipes/03-apps-side-by-side.md), hear each other through the transport.

## Related

- [Transports](02-transports.md): what carries the messages.
- [Metrics](../log/15-performance-measurement.md): where `messageBus.publishFailed` goes.
