# Sockets

For every socket controller in the manifest the generator writes a contract: a constant that carries the types of its commands, streams and events. [`@spinajs/http-socket-client`](../http-socket-client/README.md) holds the connection, the contract types it, and optional React hooks subscribe components to it.

## Contracts

Take a controller with the prefix `chat`, a command `send`, a stream `history` and an `@OnEvent('typing')` handler. It is bound to a contract that declares the server event `chat.message`. The generator writes this in `client.ts`:

```ts
export const chatContract = defineContract<{
  commands: { 'chat.send': [{ text: string }, { id: string }]; 'chat.history': [{ since: string }, AsyncIterable<ChatMessage>] };
  events: { 'chat.message': ChatMessage };
  clientEvents: { 'chat.typing': { on: boolean } };
}>();
```

The constant is named after the controller's prefix (its class name when the prefix is empty) in camel case, then `Contract`. Commands and client events have the name the server registers: the prefix, a dot and the name of the handler. A server event has the name the contract gives it, which must be the name the server passes to `emit()`. Use the constant with a socket client:

```ts
import { SocketClient } from '@spinajs/http-socket-client';
import { chatContract } from './generated/client.js';

const socket = new SocketClient({ url: 'https://api.example.com' });
const chat = socket.typed(chatContract);

const { id } = await chat.command('chat.send', { text: 'hello' }, { whenOffline: 'wait' });
for await (const message of chat.stream('chat.history', { since: '2026-01-01' })) console.log(message.text);
const stop = chat.on('chat.message', (message) => console.log(message.id));
chat.emit('chat.typing', { on: true });
```

- `client.ts` imports `@spinajs/http-socket-common`, so install it with `@spinajs/http-socket-client`. An app that uses no sockets generates with `--no-socket`.
- A command that filters fields (`@SocketAccess(..., { fields })`) has the result `Redacted<T>`: every property is optional.
- `clientEvents` are the `@OnEvent` handlers of the controller: what a client sends with `emit()`.
- `events` are what the server sends. The build knows them only from the contract the controller is bound to, `@SocketController('chat', { contract })` ([Typed contracts](../http-socket-client/07-typed-contracts.md)). Without one `events` is empty, `chat.on()` takes only the events of the client itself, and no event hook is written.
- `requests`, the questions the server asks a client, are not generated: `chat.handle()` takes no name. Call `handle()` on the untyped socket client, or on `typed()` with your own contract ([Server requests](../http-socket-client/09-server-requests.md)).
- One socket client serves every contract: call `typed()` once per contract.

## Socket hooks

```sh
spinajs generate:client --hooks react-query,swr --socket-hooks
```

`socketHooks: true` writes `client.socket.ts`, whatever the hook library, and `client.socket-swr.ts` when `hooks` has `swr`. The hooks take the typed socket client as their first argument; there is no provider for it.

| Generated | For | Returns |
| --- | --- | --- |
| `ChatSocket` | the contract | the type of `socket.typed(chatContract)` |
| `useChatMessageEvent(socket, listener)` | each server event | nothing; calls the current `listener` for every event while the component is mounted |
| `useChatHistoryStream(socket, payload \| null)` | each stream command | `SocketStreamState<Item>`: `items`, `status` (`idle`, `streaming`, `done`, `error`) and `error` |
| `useChatMessageLatest(socket)` | each server event, with `swr` | SWR's `{ data, error }`, where `data` is the last event |

```tsx
'use client';
import { useState } from 'react';
import { useChatHistoryStream, useChatMessageEvent, type ChatSocket } from './generated/client.socket.js';
import type { ChatMessage } from './generated/client.js';

export function Chat({ socket, since }: { socket: ChatSocket; since: string | null }) {
  const [live, setLive] = useState<ChatMessage[]>([]);
  const history = useChatHistoryStream(socket, since ? { since } : null);
  useChatMessageEvent(socket, (message) => setLive((list) => [...list, message]));

  if (history.status === 'error') return <p>Could not load the history.</p>;
  return <ul>{[...history.items, ...live].map((m) => <li key={m.id}>{m.text}</li>)}</ul>;
}
```

- **Create the typed client once**, outside the component or in a `useState` initialiser, and connect and close it yourself. The hooks subscribe; they do not open or close the connection.
- **A stream starts again** when the socket or the JSON of the payload changes, so an inline payload object is safe. `null` turns it off and empties `items`. Unmounting cancels the stream.
- **Every item stays in `items`.** For a stream without an end, read `chat.stream()` in an effect and keep what you need.
- **Commands get no hook.** Call `chat.command()` in an event handler, or give it to `useMutation`.
- `useChatMessageLatest` keeps one subscription per socket, contract and event, shared by the components that use it, and shows only the last event. Use the event hook when every event counts.

## Names the generator refuses

- A server event named like an event of the socket client itself: `state`, `auth_required`, `incompatible`, `refused`, `acked`, `failed`, `held`. `on()` would listen to the client's own.
- A stream payload that may be `null`, or `unknown`: `null` turns the hook off. The check does not see a `null` behind a `$ref` to `{}`, `not`, `if`/`then`/`else`, or a `$ref` with a sibling `type: 'null'`; keep it out of those payloads yourself.
- Two hooks or types with one name, for example the events `chat.message.sent` and `chat.message-sent`.

Rename the command or the event, or generate without `--socket-hooks`: the contracts have none of these limits.

## Related

- [Commands](../http-socket-client/02-commands.md), [Events](../http-socket-client/03-events.md) and [Streams](../http-socket-client/06-streams.md) of the socket client
- [Wire protocol](../http-socket-common/01-wire-protocol.md)
- [AsyncAPI](../asyncapi/README.md): the same controllers as a document
