# `@spinajs/redis`

The base class for a service that keeps its own Redis connection. It opens an [ioredis](https://github.com/redis/ioredis) client from a configuration section you name, logs an outage once, keeps keys and passwords out of errors, and closes with the app.

## Install

```sh
npm install @spinajs/redis @spinajs/configuration ioredis
```

## Features

| Feature | What it does |
| --- | --- |
| [Redis connection](01-redis-connection.md) | Subclass `RedisConnection`, run commands and transactions, test against `FakeRedis` |

## Quick start

```ts sample
import { Config } from '@spinajs/configuration';
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { RedisConnection } from '@spinajs/redis';
import type { RedisConnectionOptions } from '@spinajs/redis';

@Singleton()
@Injectable()
export class StockRedisConnection extends RedisConnection {
  @Config('stock.redis')
  protected Options: RedisConnectionOptions;

  @Logger('stock')
  protected Log: Log;
}

@Injectable()
export class StockCounter {
  @Autoinject(StockRedisConnection)
  protected Connection: StockRedisConnection;

  /** Takes one item; the answer is what is left. */
  public take(sku: string): Promise<number> {
    return this.Connection.run((client) => client.decr(`stock:${sku}`));
  }
}
```

`stock.redis` holds any ioredis options (`host`, `port`, `password`, `db`, `keyPrefix`, `tls`, `sentinels`, ...) or a `url`.

## Not in this package

No cache, session store or queue: those packages use a connection, they are not part of it. There is no connection shared by the whole app either. Each subclass opens its own, because a cache gives up on a slow Redis early and a session store must not.

## Related packages

- [`@spinajs/cache-redis`](../cache-redis/README.md): keeps the entries of `@spinajs/cache` in Redis.
- [`@spinajs/session-provider-redis`](../session-provider-redis/README.md): keeps sessions in Redis.
- [`@spinajs/email-verification-redis`](../email-verification-redis/README.md): keeps verdicts and domain lists in Redis.
