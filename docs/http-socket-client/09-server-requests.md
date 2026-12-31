# Server requests

`client.handle(name, handler)` answers a question the server asks this client with [`SocketHub.request()`](../http-socket/07-rooms-and-push.md#ask-a-client-and-wait). Use it for a worker or a device the server has to ask, such as "how many slots are free?". For news that needs no answer use [events](03-events.md).

## How it works

1. The server sends an `ask` frame with a name and a payload to one connection.
2. `SocketClient` runs the handler set for that name.
3. The value the handler returns, or its promise resolves to, goes back as the result; `null` when it returns nothing.
4. The server waits for `timeoutMs`, which it sets for each request.

`handle()` returns an `Unsubscribe` function that removes the handler.

| The client | The server gets |
| --- | --- |
| The handler returns a value | The value |
| The handler throws a `SocketException` | Its `code`; `message` and `details` as the cause |
| The handler throws anything else | `failed_precondition`; the error itself goes to `onListenerError` and stays on this side |
| No handler for the name | `unimplemented` |
| The connection drops before the answer | `unavailable`, or `deadline_exceeded` when another instance asked |

## Important behaviour

- One handler per name: a second `handle()` for the same name throws an `Error`.
- Handlers stay set over reconnects. Set them before the first connection: the client connects in a microtask after the constructor.
- An answer that is ready while the client is offline, or after it reconnected, is dropped: it belongs to the old connection. The server does not ask again by itself.
- The server's timeout does not stop the handler; keep it short.
- Keep a result small. The server refuses an answer above its `http.socket.maxPayloadBytes` (1 MiB by default), and above twice that socket.io closes the connection.
- A result JSON cannot hold, such as a `BigInt`, is reported to `onListenerError`, and the server runs into its timeout.
- The payload is not checked at runtime. A [contract](07-typed-contracts.md) with `requests` checks names, payloads and results when you compile: `client.typed(workerContract).handle('pool.status', ...)`.

## Best practices

- Answer from state you already hold. Long work belongs in a [command](02-commands.md) that the client sends when it is done.
- Throw a `SocketException` when the server should tell the reasons apart.

## Examples

### Tell the server how busy a worker is

```ts sample
import { SocketClient, SocketException } from '@spinajs/http-socket-client';

interface Pool {
  size: number;
  busy: number;
}

export function answerPoolStatus(client: SocketClient, pools: ReadonlyMap<string, Pool>): () => void {
  return client.handle<{ poolId: string }>('pool.status', ({ poolId }) => {
    const pool = pools.get(poolId);
    if (!pool) {
      throw new SocketException('not_found', `this worker does not run the pool ${poolId}`);
    }
    return { free: pool.size - pool.busy };
  });
}
```

## Related

- [Rooms and server push](../http-socket/07-rooms-and-push.md#ask-a-client-and-wait): the server side, and every error it can get.
- [Events](03-events.md): one-way messages in both directions.
- [Errors and retries](08-errors-and-retries.md): `SocketException`.
