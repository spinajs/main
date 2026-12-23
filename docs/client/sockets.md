# Sockets

For every socket controller in the manifest the generator writes a contract: a constant that carries the types of its commands, streams and events. [`@spinajs/http-socket-client`](../http-socket-client/README.md) holds the connection, the contract types it, and optional React hooks subscribe components to it.

## Contracts

A controller with the prefix `chat`, a command `send`, a stream `history` and an event `message` gives this in `client.ts`:

```ts
export const chatContract = defineContract<{
  commands: { send: [{ text: string }, { id: string }]; history: [{ since: string }, AsyncIterable<ChatMessage>] };
  events: { message: ChatMessage };
}>();
```

The name is the controller's prefix (its class name when the prefix is empty) in camel case, then `Contract`. Use it with a socket client:

```ts
import { SocketClient } from '@spinajs/http-socket-client';
import { chatContract } from './generated/client.js';

const socket = new SocketClient({ url: 'https://api.example.com' });
const chat = socket.typed(chatContract);

const { id } = await chat.command('send', { text: 'hello' }, { whenOffline: 'wait' });
for await (const message of chat.stream('history', { since: '2026-01-01' })) console.log(message.text);
const stop = chat.on('message', (message) => console.log(message.id));
```

- `client.ts` imports `@spinajs/http-socket-common`, so install it with `@spinajs/http-socket-client`. An app that uses no sockets generates with `--no-socket`.
- A command that filters fields (`@SocketAccess(..., { fields })`) has the result `Redacted<T>`: every property is optional.
- The manifest records commands and server events. Events a client sends are not in the contract, so `chat.emit()` accepts no name. Declare those in a contract of your own ([Typed contracts](../http-socket-client/07-typed-contracts.md)).
- One socket client serves every contract: call `typed()` once per contract.

## Socket hooks

```sh
spinajs generate:client --hooks react-query,swr --socket-hooks
```

`socketHooks: true` writes `client.socket.ts`, whatever the hook library, and `client.socket-swr.ts` when `hooks` has `swr`. The hooks take the typed socket client as their first argument; there is no provider for it.

| Generated | For | Returns |
| --- | --- | --- |
| `ChatSocket` | the contract | the type of `socket.typed(chatContract)` |
| `useChatMessageEvent(socket, listener)` | each event | nothing; calls the current `listener` for every event while the component is mounted |
| `useChatHistoryStream(socket, payload \| null)` | each stream command | `SocketStreamState<Item>`: `items`, `status` (`idle`, `streaming`, `done`, `error`) and `error` |
| `useChatMessageLatest(socket)` | each event, with `swr` | SWR's `{ data, error }`, where `data` is the last event |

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

- An event named like an event of the socket client itself: `state`, `auth_required`, `incompatible`, `refused`, `acked`, `failed`, `held`. `on()` would listen to the client's own.
- A stream payload that may be `null`, or `unknown`: `null` turns the hook off. The check does not see a `null` behind a `$ref` to `{}`, `not`, `if`/`then`/`else`, or a `$ref` with a sibling `type: 'null'`; keep it out of those payloads yourself.
- Two hooks or types with one name, for example the events `chat.message` and `chat:message`.

Rename the command or the event, or generate without `--socket-hooks`: the contracts have none of these limits.

## Related

- [Commands](../http-socket-client/02-commands.md), [Events](../http-socket-client/03-events.md) and [Streams](../http-socket-client/06-streams.md) of the socket client
- [Wire protocol](../http-socket-common/01-wire-protocol.md)
- [AsyncAPI](../asyncapi/README.md): the same controllers as a document
