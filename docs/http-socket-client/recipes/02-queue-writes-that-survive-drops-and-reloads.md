# Queue writes that survive drops and reloads

A plain command that was sent when the connection dropped has an unknown outcome: it may have run, or not. `client.durable()` writes each command to an outbox first, sends it in order, and sends it again after every drop, reload or restart. With an idempotent command on the server, each write runs exactly once and never overtakes the one before it.

## When to use

- Users edit while the network comes and goes (a mobile web app, a field tool), and no edit may be lost or applied twice.
- Edits depend on each other: a rename sent after a create must not run before it.
- A Node worker must deliver results across its own restarts.

## What you need

- Packages: `@spinajs/http-socket-client` (`/browser` for `IndexedDbOutboxStore`, `/node` for `FileOutboxStore`), and `@spinajs/http-socket` with `@spinajs/authn-http` on the server.
- A `clientId` your app stores once per install. Any `outbox` option requires one.
- A connected client: see [Connect with a token and recover from stops](01-connect-with-a-token-and-recover-from-stops.md).

## Steps

1. On the server, declare the command `idempotent`. With `ordered: 'client'`, a command also waits in the server's queue behind its predecessor from the same client.

```ts sample
import { Authenticated } from '@spinajs/authn-http/socket';
import { BaseSocketController, Command, Payload, SocketController, SocketPolicy } from '@spinajs/http-socket';

interface TaskChange {
  id: string;
  title: string;
  done: boolean;
}

@SocketController('tasks')
@SocketPolicy(Authenticated)
export class TasksSocket extends BaseSocketController {
  protected tasks = new Map<string, TaskChange>();

  @Command('save', { idempotent: true, ordered: 'client' })
  public async save(@Payload() change: TaskChange) {
    this.tasks.set(change.id, change);
    return { id: change.id, savedAt: new Date().toISOString() };
  }
}
```

2. On the client, give it a persistent outbox and the stored `clientId`. Subscribe to `acked` and `failed`: they also fire for writes queued before a reload, which no caller waits for any more.

```ts sample
import { SocketClient } from '@spinajs/http-socket-client';
import { IndexedDbOutboxStore } from '@spinajs/http-socket-client/browser';

export interface TaskChange {
  opId: string;
  id: string;
  title: string;
  done: boolean;
}

export interface TaskView {
  markSaved(opId: string): void;
  markRejected(opId: string, reason: string): void;
}

function storedClientId(): string {
  const existing = localStorage.getItem('tasks.clientId');
  if (existing) return existing;
  const created = `web-${crypto.randomUUID()}`;
  localStorage.setItem('tasks.clientId', created);
  return created;
}

export function startTasks(view: TaskView, token: () => Promise<string>) {
  const outbox = new IndexedDbOutboxStore('tasks');
  const client = new SocketClient({
    url: 'https://app.example.com',
    clientId: storedClientId(),
    auth: async () => ({ token: await token() }),
    outbox,
  });

  client.on('acked', ({ entry }) => view.markSaved((entry.payload as TaskChange).opId));
  client.on('failed', ({ entry, error }) => view.markRejected((entry.payload as TaskChange).opId, error.message));

  return {
    save(change: TaskChange): void {
      // the opId is the idempotency key: a double click or a retried save runs once
      client.durable('tasks.save', change, { key: change.opId }).catch(() => undefined);
    },
    async stop(): Promise<void> {
      await client.close();
      await outbox.close();
    },
  };
}
```

3. Resume after the credentials ran out. A durable command refused as `unauthenticated` is not lost: it stays queued, `held` fires once, and the queue sends nothing until the connection comes online again.

```ts sample
import { SocketClient } from '@spinajs/http-socket-client';

export function resumeAfterSignIn(client: SocketClient, signIn: () => Promise<void>): void {
  client.on('held', async () => {
    await signIn();
    // a new connection carries the new token and opens the queue again
    client.disconnect();
    client.connect();
  });
  client.on('auth_required', async () => {
    await signIn();
    client.connect();
  });
}
```

4. Show and clear the writes the server refused for good. They stay in the store's failed list until you clear them.

```ts sample
import type { FailedOutboxEntry, OutboxStore } from '@spinajs/http-socket-client';

export async function takeRejected(outbox: OutboxStore): Promise<FailedOutboxEntry[]> {
  const rejected = await outbox.failed();
  // export or show them first: clearFailed() deletes them
  await outbox.clearFailed(rejected.map((entry) => entry.seq));
  return rejected;
}
```

## How it works

```mermaid
sequenceDiagram
  participant App
  participant Client as SocketClient
  participant Outbox as OutboxStore
  participant Server
  App->>Client: durable('tasks.save', change, { key })
  Client->>Outbox: add({ name, payload, key })
  Client->>Server: cmd { idempotencyKey, after: previous key }
  Note over Client,Server: connection drops, the page reloads
  Client->>Outbox: pending()
  Client->>Server: cmd again, same key
  Server-->>Client: stored reply (the handler ran once)
  Client->>Outbox: remove(seq)
  Client-->>App: acked
```

1. `durable()` checks the call first: a `key` that is not 1 to 256 printable ASCII characters, or starts with `${clientId}:`, rejects with a `RangeError`; a payload that cannot be serialized or exceeds `durable.maxPayloadBytes` (1 MiB) rejects with `invalid_argument`. Nothing is stored then.
2. The command is persisted with `add()` before it is sent. Without your `key`, the key is `${clientId}:<random nonce>`, stored with the entry.
3. Entries go out in order, at most `durable.window` (16) unanswered at once. Each request names the previous entry's key in `after`, so the server runs it only after its predecessor completed.
4. A drop requeues every unanswered entry; the next connection sends them again with the same keys. An entry unanswered for `durable.ackTimeoutMs` (60 s) on a live connection is sent again too. The server runs each key once and replays its stored reply.
5. A retryable refusal (`unavailable`, `resource_exhausted`) pauses the whole queue with the reconnect backoff, then probes with the oldest entry alone. A refusal with `retryable: false` moves the entry to the failed list.
6. The caller and the `acked` / `failed` listeners hear about an outcome only after the store holds it, in send order.

The full flow, fences and close rules: [Durable commands](../04-durable-commands.md). The server side: [Durable commands: idempotency and ordering](../../http-socket/12-durable-commands.md).

## Variations

- **A Node worker.** `FileOutboxStore` keeps the queue in one JSON file, written through a temp file, `fsync` and rename. Payloads must survive a JSON round trip: `add()` refuses binary, `Date`, `Map` and class instances.

```ts sample
import { SocketClient } from '@spinajs/http-socket-client';
import { FileOutboxStore } from '@spinajs/http-socket-client/node';

export function startReporter(token: string): (reading: { sensorId: string; at: string; value: number }) => void {
  const client = new SocketClient({
    url: 'https://api.example.com',
    clientId: 'sensor-gateway-7',
    auth: () => ({ token }),
    outbox: new FileOutboxStore('/var/lib/sensor-gateway/outbox.json'),
    durable: { window: 32 },
  });

  return (reading) => {
    client.durable('readings.record', reading, { key: `${reading.sensorId}@${reading.at}` }).catch(() => undefined);
  };
}
```

- **Your own store.** Implement the six methods of `OutboxStore` to keep the queue elsewhere, or wrap a shipped store to observe it ([Outbox stores](../05-outbox-stores.md)).
- **Typed durable calls.** `client.typed(contract).durable(...)` checks the name and payload at compile time ([Type commands, streams and events with a shared contract](03-type-commands-streams-and-events-with-a-shared-contract.md)).
- **Await the result.** `await client.durable(...)` resolves with the server's reply once this command and every earlier one have settled. Use it where the next step needs the reply, for example the id of a created record.

## Pitfalls

- An `outbox` without `clientId` throws a `RangeError` in the constructor: a new random id after a reload would break exactly-once and ordering. Store the id once and reuse it.
- A server command without `idempotent: true` answers a request with an idempotency key with `failed_precondition`, which is not retryable: every durable call to it ends in the failed list.
- A durable command has no timeout and no `traceparent`: it waits until the server answers. Do not use it for reads; use `command()`.
- An unhandled `durable()` promise rejects on a permanent refusal and on `close()`. Attach a `catch`, or follow `acked` / `failed`.
- One live client per outbox. A second tab that opens `IndexedDbOutboxStore('tasks')` gets `outbox "tasks" is already open in another tab or client` from every store call: its startup read reaches `onListenerError` and its `durable()` calls reject.
- `await client.close()` before you open another client or store on the same outbox, and keep the `acked` / `failed` listeners until it resolves. `close()` does not close the store: call `outbox.close()` on an `IndexedDbOutboxStore` to release its lock.
- Set `durable.maxPayloadBytes` to the server's limit. A larger limit lets a command into the outbox that the server then refuses for size.

## See also

- [Durable commands](../04-durable-commands.md)
- [Outbox stores](../05-outbox-stores.md)
- [Errors and retries](../08-errors-and-retries.md)
- [Durable commands: idempotency and ordering](../../http-socket/12-durable-commands.md)
- [Make a create route safe to retry](../../http/recipes/07-make-create-safe-to-retry.md): the same exactly-once idea for HTTP routes.
