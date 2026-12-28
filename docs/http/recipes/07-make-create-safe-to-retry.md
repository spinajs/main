# Make a create route safe to retry

A client that lost the answer to `POST /orders` cannot know whether the order was placed. With `@Idempotent()` it sends the same `Idempotency-Key` again: the first request runs the route, and every repeat gets the stored reply instead of placing a second order.

## When to use

- A route creates something or moves money, and clients retry on timeouts or dropped connections (mobile apps, queues, partner integrations).
- You need "at most once per key" without writing the bookkeeping yourself.

## What you need

- Packages: `@spinajs/http`, `@spinajs/idempotency`; for the default store also an ORM driver and `@spinajs/orm-cli`
- A store for the keys: `OrmIdempotencyStore` (the default, a `__idempotency` table on the `default` connection) or `MemoryIdempotencyStore` for one process; see [`@spinajs/idempotency`](../../idempotency/README.md).

## Steps

1. Import `@spinajs/idempotency` in the app entry, before the boot, so the ORM store's model and migration are known when the ORM resolves:

```ts sample
import '@spinajs/idempotency';
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';

async function main() {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }
  await DI.resolve(Configuration);
  await DI.resolve(fsService);
  await DI.resolve(Controllers);
  await (await DI.resolve(HttpServer)).start();
}

void main();
```

   An app without a database keeps the keys in memory instead:

```ts
export default {
  idempotency: { store: 'MemoryIdempotencyStore' },
};
```

2. For the default store, configure the `default` connection and import its driver ([Connections](../../orm/01-connections.md)), then create the `__idempotency` table before the first start:

```sh
npx spinajs migrate-up
```

   The app never creates it: while the migration is pending, the ORM refuses to resolve and the boot fails. The command must load the driver and `@spinajs/idempotency` too: list the module that imports them in [`system.cli.imports`](../../cli/01-running-the-cli.md#configuration).

3. Mark the route. With `required: true` a request without the header is refused with 400, so no client can forget it.

```ts sample
import { Singleton, Autoinject } from '@spinajs/di';
import { BaseController, BasePath, Body, Created, Idempotent, Post } from '@spinajs/http';
import { Schema } from '@spinajs/validation';

@Schema({
  type: 'object',
  properties: {
    sku: { type: 'string', minLength: 1 },
    quantity: { type: 'integer', minimum: 1 },
  },
  required: ['sku', 'quantity'],
})
export class NewOrder {
  public sku: string;
  public quantity: number;

  constructor(data: Partial<NewOrder>) {
    Object.assign(this, data);
  }
}

@Singleton()
export class OrderBook {
  protected Count = 0;

  public async place(order: NewOrder) {
    return { id: ++this.Count, ...order, status: 'placed' };
  }
}

@BasePath('orders')
export class OrdersController extends BaseController {
  @Autoinject()
  protected Orders: OrderBook;

  /** POST /orders with Idempotency-Key: <a random UUID per order> */
  @Post('/')
  @Idempotent({ required: true, ttl: '24h' })
  public async create(@Body() order: NewOrder) {
    return new Created(await this.Orders.place(order));
  }
}
```

4. On the client, draw one random UUID per operation and send it with every attempt of that operation. Repeat after a lost answer, a 5xx, 408, 409, 425 or 429; every other refusal is final:

```ts sample
import { randomUUID } from 'node:crypto';

const RETRYABLE = new Set([408, 409, 425, 429]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function placeOrder(order: { sku: string; quantity: number }): Promise<unknown> {
  const key = randomUUID();

  for (let attempt = 1; attempt <= 5; attempt++) {
    let res: Response | undefined;
    try {
      res = await fetch('https://shop.example.com/orders', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        body: JSON.stringify(order),
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // The answer was lost: send the same request with the same key again.
    }
    if (res && !res.ok && res.status < 500 && !RETRYABLE.has(res.status)) {
      throw new Error(`order refused with ${res.status}`);
    }
    await sleep(Number(res?.headers.get('retry-after') ?? attempt * 0.5) * 1000);
  }
  throw new Error('order not confirmed');
}
```

5. Try it:

```sh
KEY=$(uuidgen)
curl -i -X POST localhost:3000/orders -H "idempotency-key: $KEY" -H 'content-type: application/json' -d '{"sku":"LMP-1","quantity":1}'
# 201 {"id":1,...}
curl -i -X POST localhost:3000/orders -H "idempotency-key: $KEY" -H 'content-type: application/json' -d '{"sku":"LMP-1","quantity":1}'
# 201 {"id":1,...} with Idempotent-Replayed: true; no second order
curl -i -X POST localhost:3000/orders -H "idempotency-key: $KEY" -H 'content-type: application/json' -d '{"sku":"LMP-1","quantity":5}'
# 422 idempotency.key-reuse: the same key with another body
```

## How it works

| Request | Answer |
| --- | --- |
| first request with a key | the route runs; a 2xx or 4xx JSON reply is stored for `ttl` |
| repeat of a completed key | the stored status, body and route headers, plus `Idempotent-Replayed: true` |
| repeat while the first still runs | 409 `idempotency.in-flight` with `Retry-After` |
| repeat with another body or URL | 422 `idempotency.key-reuse` |
| a claim inside a database transaction that lost a deadlock or serialization check | 409 `idempotency.claim-conflict` with `Retry-After: 1` |
| 5xx, 401, 403, 408, 425 or 429 reply, or a reply that is not JSON | not stored; the key is released, so a retry runs the route again |

- A key belongs to one route and one principal: the same key from two users runs twice. Anonymous callers share one key space, so they must send a random UUID (v4 or v7), or get 400 `idempotency.key-not-random`.
- For a signed-in user, a repeat of a completed key is replayed before the policies run: an operation that already committed (a delete, a submit) is not refused by a policy that now sees the new state.
- The route runs **at least** once. If the process dies after the claim, the key stays claimed until its lease (`idempotency.lease`, 30 s) ends, and then a retry runs the route again.

Every case and option: [Idempotency-Key](../26-idempotency.md).

## Variations

- **Optional keys.** `@Idempotent()` (default `required: false`) runs requests without the header as usual and protects those that send one.
- **Compare the URL only.** `fingerprint: 'none'` replays a repeat whatever its body.
- **Large replies.** A reply above `maxReplyBytes` (1 MiB) is not stored and its key is released; raise it for a route that answers more.
- **Clients with their own random keys.** `sharedScope: 'any'` accepts any key from anonymous callers, for clients that already draw their keys at random in another format.
- **With a rate limit.** Put `@RateLimit` below `@Idempotent()` to count retries; above it, replays and 409s are not counted ([Rate-limit expensive routes](06-rate-limit-routes.md)).

## Pitfalls

- Without `import '@spinajs/idempotency'` before the boot, the ORM store has no model: the first `@Idempotent` route fails the boot with `RouteRegistrationException`.
- Only JSON replies are stored. A route that answers a file, a redirect or HTML gets no replay.
- Keep request-wide transactions (a server middleware or a policy that opens one) off `@Idempotent` routes: the claim then joins that transaction, and concurrent repeats wait on the row instead of getting 409.
- A key derived from the client's data (`cart-42`) is refused for anonymous callers. Draw a fresh `randomUUID()` per operation and reuse it only for retries of that operation.
- A tenant your own code reads from a header is not part of the key's scope: put it in the URL or the body, or use `@spinajs/tenancy-http`, whose tenant is.

## See also

- [Idempotency-Key](../26-idempotency.md)
- [`@spinajs/idempotency`](../../idempotency/README.md)
- [Build a validated JSON API](01-build-a-json-api.md)
