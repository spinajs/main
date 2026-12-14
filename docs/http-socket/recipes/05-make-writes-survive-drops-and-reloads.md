# Make socket writes survive drops and reloads

Let a client queue writes while it is offline and send them when it reconnects, each one run once and in order on the server. The example is a warehouse scanner that records stock counts in a cold store with patchy Wi-Fi; the same setup serves document edits, orders and form submissions.

## When to use

- A client keeps working offline, and its writes must reach the server after a drop, a page reload or a process restart.
- A resend after a lost reply must not run the write twice.
- Writes of one client depend on each other (create, then correct) and must not overtake each other.

## What you need

- Packages: `@spinajs/http-socket`, `@spinajs/di`, `@spinajs/exceptions`; `@spinajs/http-socket-client` on the client.
- A principal on each connection ([Authenticate socket connections](02-authenticate-connections-and-close-revoked-ones.md)) and a policy such as `SignedIn` from [recipe 01](01-push-live-updates-to-a-room.md).
- For several server instances: `@spinajs/idempotency` with its database table, and a socket.io adapter.

## Steps

1. Declare the write commands `idempotent` and `ordered: 'client'`. Check the signal before you commit, and make the commit the last step: a command that throws after it committed releases its key, and a resend runs it again.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { ResourceNotFound } from '@spinajs/exceptions';
import { BasePolicy } from '@spinajs/http';
import { BaseSocketController, Command, Connection, Payload, Signal, SocketConnection, SocketController, SocketPolicy } from '@spinajs/http-socket';

// The policy of recipe 01.
declare const SignedIn: new () => BasePolicy;

export interface StockCount {
  countId: string;
  location: string;
  sku: string;
  quantity: number;
}

@Injectable()
export class StockLedger {
  protected locations = new Set(['A-01-03', 'COLD-02']);
  protected counts = new Map<string, StockCount & { by: string }>();

  public async record(count: StockCount, by: string) {
    if (!this.locations.has(count.location)) {
      throw new ResourceNotFound(`location ${count.location} does not exist`);
    }
    this.counts.set(count.countId, { ...count, by });
    return { countId: count.countId };
  }

  public async correct(countId: string, quantity: number) {
    const count = this.counts.get(countId);
    if (!count) {
      throw new ResourceNotFound(`count ${countId} does not exist`);
    }
    count.quantity = quantity;
    return { countId, quantity };
  }
}

const COUNT = {
  type: 'object',
  required: ['countId', 'location', 'sku', 'quantity'],
  properties: { countId: { type: 'string', minLength: 1 }, location: { type: 'string' }, sku: { type: 'string' }, quantity: { type: 'integer', minimum: 0 } },
  additionalProperties: false,
};

const CORRECTION = { type: 'object', required: ['countId', 'quantity'], properties: { countId: { type: 'string' }, quantity: { type: 'integer', minimum: 0 } }, additionalProperties: false };

@SocketController('stock')
@SocketPolicy(SignedIn)
export class StockSocket extends BaseSocketController {
  @Autoinject()
  protected Ledger: StockLedger;

  @Command('count', { idempotent: true, ordered: 'client', schema: COUNT })
  public async count(@Payload() req: StockCount, @Connection() conn: SocketConnection, @Signal() signal: AbortSignal) {
    signal.throwIfAborted();
    return this.Ledger.record(req, conn.principal.id);
  }

  @Command('correct', { idempotent: true, ordered: 'client', schema: CORRECTION })
  public async correct(@Payload() req: { countId: string; quantity: number }, @Signal() signal: AbortSignal) {
    signal.throwIfAborted();
    return this.Ledger.correct(req.countId, req.quantity);
  }
}
```

2. Send the writes with `client.durable()` and a persistent outbox. The client stores each command before it sends it, resends it after every drop, and settles callers in send order. Use the operation's own id as the key, so a scanner that records the same count twice still writes once.

```ts sample
import { FileOutboxStore, SocketClient } from '@spinajs/http-socket-client/node';

interface StockCount {
  countId: string;
  location: string;
  sku: string;
  quantity: number;
}

export function startScanner(deviceToken: string) {
  const client = new SocketClient({
    url: 'https://ops.example.com',
    clientId: 'scanner-12',
    auth: () => ({ deviceToken }),
    outbox: new FileOutboxStore('/var/lib/scanner/outbox.json'),
  });

  client.on('acked', ({ entry }) => console.log(`saved ${entry.key}`));
  client.on('failed', ({ entry, error }) => console.error(`refused ${entry.key}: ${error.code} ${error.message}`));

  return {
    count: (count: StockCount) => client.durable('stock.count', count, { key: count.countId }).catch(() => undefined),
    correct: (countId: string, quantity: number) => client.durable('stock.correct', { countId, quantity }, { key: `${countId}:fix:${quantity}` }).catch(() => undefined),
    close: () => client.close(),
  };
}
```

3. Running several instances: replace the per-process memory store with the shared store of `@spinajs/idempotency`, add an adapter, and keep each client on one instance. `service: null` makes sockets claim keys in `IdempotencyService`'s store, `OrmIdempotencyStore` by default, which has a lease, so a key a crashed instance held is taken over when the lease ends. Import `@spinajs/idempotency` in the app entry before the boot, so the ORM migrates its `__idempotency` table.

```ts
// src/config/sockets.ts, with @socket.io/redis-adapter and redis installed
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';

const pub = createClient({ url: process.env.REDIS_URL });
const sub = pub.duplicate();
await Promise.all([pub.connect(), sub.connect()]);

export default {
  http: {
    socket: {
      adapter: createAdapter(pub, sub),
      transports: ['websocket'],
      idempotency: { service: null, ttlMs: 24 * 60 * 60_000, maxEntries: 100_000 },
    },
  },
};
```

## How it works

```mermaid
sequenceDiagram
  participant Q as client durable queue
  participant I as IdempotencyStage
  participant O as OrderingStage
  participant H as StockSocket.correct
  Q->>I: cmd stock.correct, key k2, after k1
  I->>I: claim k2 in the store
  I->>O: next()
  O->>O: wait for the client's queue place, check k1 completed
  O->>H: run
  H-->>O: result
  O->>I: record the reply under k2
  I-->>Q: reply
  Note over Q,I: the reply is lost, the client resends k2
  Q->>I: cmd stock.correct, key k2
  I-->>Q: stored reply, the handler does not run
```

1. The client sends each durable command with `idempotencyKey` and `after`, the key of the command before it.
2. `IdempotencyStage` (order 500) claims the key, scoped by principal and `clientId`. A completed key answers its stored reply; a key running on this instance waits for that run; a key running elsewhere answers a retryable `unavailable`.
3. `OrderingStage` (order 550) runs `ordered: 'client'` commands one at a time per principal and `clientId`, across reconnects, and only after `after` completed.
4. A result, or an error a retry cannot fix (`not_found`, `forbidden` ...), is stored for `ttlMs`. A retryable error, `unauthenticated` and the call's own abort release the key, so the resend runs again.
5. On the client, a stored error moves the entry to the outbox's failed list and fires `failed`; `unauthenticated` fires `held` and pauses the queue until the connection is online again.

Details: [Durable commands](../12-durable-commands.md), [client durable commands](../../http-socket-client/04-durable-commands.md) and [Running several instances](../17-several-instances.md).

## Variations

- **Browsers.** Use `IndexedDbOutboxStore` from `@spinajs/http-socket-client/browser`, and keep the `clientId` in `localStorage`: a new `clientId` after a reload breaks the ordering and the key scope.
- **Ordering per connection only.** `ordered: 'connection'` queues the commands of one connection; it ends with the connection.
- **Keys per tenant.** Every registered `IdempotencyScopePart` of `@spinajs/http` adds to the key scope; `@spinajs/tenancy-http` adds the tenant, so one user's key in two tenants is two keys.
- **Show refused writes.** Read the store's `failed()` list to show or export refused commands, then `clearFailed()`.

## Pitfalls

- A stored reply is replayed before the policies run: a resend gets the outcome of the run it repeats, even when a policy would refuse it now ([Idempotency before policies](../04-command-pipeline.md#idempotency-before-policies)).
- A key reused with another command name or payload answers `failed_precondition` with `details.reason: 'idempotency_key_reuse'`. Derive keys from the operation, not from a counter that restarts.
- `MemoryIdempotencyStore`, the default, is per process: exactly-once across drops and graceful restarts, not across crashes or instances.
- `ordered` queues and the `after` fence are per instance. With several instances, route a client's connections to one instance (sticky by user or device).
- A command offline for longer than `http.socket.idempotency.ttlMs` runs again when it finally arrives. Keep `ttlMs` above the longest offline period you support.
- A stream handler cannot be `idempotent` or `ordered`.

## See also

- [Durable commands: idempotency and ordering](../12-durable-commands.md)
- [Shutdown and connection recovery](../14-shutdown-and-recovery.md)
- [Running several instances](../17-several-instances.md)
- [`@spinajs/http-socket-client` outbox stores](../../http-socket-client/05-outbox-stores.md)
- [`@spinajs/idempotency`](../../idempotency/README.md)
