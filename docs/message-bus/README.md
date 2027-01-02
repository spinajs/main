# `@spinajs/message-bus`

Tells every process of one application that something changed. A message is a list of tags, such as `prices:eur`. The listeners of the publishing process hear it at once, those of the other processes through a transport. After a break in the connection a listener is told to start fresh.

## Install

```sh
npm install @spinajs/message-bus
```

## Features

| Feature | What it does |
| --- | --- |
| [Publish and listen](01-publish-and-listen.md) | Send a change, hear the changes of other processes, start fresh after a gap |
| [Transports](02-transports.md) | Choose how messages leave the process, or write your own transport |
| [Recipes](recipes/README.md) | Test two processes in one test file |

## Quick start

A service that keeps exchange rates in memory, and drops them when any process changes them:

```ts sample
import { Autoinject, Injectable, Singleton, SyncService } from '@spinajs/di';
import { MessageBus } from '@spinajs/message-bus';

@Singleton()
@Injectable()
export class ExchangeRates extends SyncService {
  @Autoinject(MessageBus)
  protected Bus: MessageBus;

  private readonly rates = new Map<string, number>();

  public override resolve(): void {
    this.Bus.subscribe(
      ({ tags }) => {
        for (const tag of tags) if (tag.startsWith('rates:')) this.rates.delete(tag.slice('rates:'.length));
      },
      () => this.rates.clear(),
    );
    super.resolve();
  }

  /** Call it after the new rate is stored. */
  public changed(currency: string): Promise<void> {
    return this.Bus.publish([`rates:${currency}`]);
  }
}
```

Without a transport package the message stays in the process. See [Transports](02-transports.md).

## Not in this package

No queue: a message is not kept for a process that is down, not sent again after a refusal, and not answered. A process that was down starts fresh. For work that must be done once, use [`@spinajs/queue`](../queue/README.md).

## Related packages

- [`@spinajs/cache`](../cache/README.md): named caches. An invalidation is a message on this bus, and every cache listens to it.
- [`@spinajs/cache-orm`](../cache-orm/03-tag-log.md#messages-of-the-message-bus) and [`@spinajs/cache-redis`](../cache-redis/02-message-transport.md): the transports that reach other processes.
- [`@spinajs/authn-token` and `@spinajs/authn-keys`](../authn/16-credential-changes.md), [`@spinajs/authz-cache`](../authz-cache/README.md) and [`@spinajs/tenancy-cache`](../tenancy-cache/README.md#tenant-changes-on-every-process): send revoked credentials, access changes and tenant changes over this bus.
- [`@spinajs/queue`](../queue/README.md): jobs and events that must not be lost.
