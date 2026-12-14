# Push live updates to the members of a room

Build a chat channel: clients join a room with a command, post messages, send typing events, and every member gets the updates pushed. The push lives in a domain service, so an http route or a job that posts a message reaches the same room.

## When to use

- Users look at the same thing (a channel, a document, an order board) and must see changes without polling.
- A command answers the caller, and the same change must reach everyone else who watches it.
- Short-lived signals (typing, cursor position) need no reply and may be dropped.

## What you need

- Packages: `@spinajs/http-socket`, `@spinajs/http`, `@spinajs/di`, `@spinajs/exceptions`; `@spinajs/http-socket-client` in the browser or Node client.
- A principal for each connection: the built-in `AuthnCredentialSource` with `@spinajs/authn`, or a source of your own ([Authenticate socket connections](02-authenticate-connections-and-close-revoked-ones.md)).

## Steps

1. Put the push into a domain service. `SocketHub.to(room).emit(name, payload)` sends an event to every connection in the room, on every instance when an adapter is configured.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { SocketHub } from '@spinajs/http-socket';

export interface ChatMessage {
  id: number;
  room: string;
  author: string;
  text: string;
  at: string;
}

@Injectable()
export class ChatService {
  @Autoinject()
  protected Hub: SocketHub;

  protected messages: ChatMessage[] = [];

  public async post(room: string, author: string, text: string): Promise<ChatMessage> {
    const message: ChatMessage = { id: this.messages.length + 1, room, author, text, at: new Date().toISOString() };
    this.messages.push(message);
    this.Hub.to(`room:${room}`).emit('chat.message', message);
    return message;
  }

  public async history(room: string, limit: number): Promise<ChatMessage[]> {
    return this.messages.filter((m) => m.room === room).slice(-limit);
  }
}
```

2. Write the socket controller. `@Command` handlers answer the caller, `@OnEvent` handlers get fire-and-forget client events, `@OnDisconnect` runs when a connection closes. Every command and event needs a `@SocketPolicy` or `@SocketAccess`, on the handler or the class: an unguarded one is refused with `forbidden`.

```ts sample
import { Autoinject } from '@spinajs/di';
import { AuthenticationFailed, Forbidden } from '@spinajs/exceptions';
import { BasePolicy } from '@spinajs/http';
import { BaseSocketController, Command, Connection, ISocketPolicyRequest, OnDisconnect, OnEvent, Payload, SocketConnection, SocketController, SocketHub, SocketPolicy } from '@spinajs/http-socket';

interface ChatMessage {
  id: number;
  room: string;
  author: string;
  text: string;
  at: string;
}

// The service of step 1.
declare class ChatService {
  post(room: string, author: string, text: string): Promise<ChatMessage>;
  history(room: string, limit: number): Promise<ChatMessage[]>;
}

type ChatConnection = SocketConnection<{ rooms?: string[] }, { name: string }>;

const ROOM = { type: 'string', pattern: '^[a-z0-9-]{1,40}$' };

export class SignedIn extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public async execute(req: unknown): Promise<void> {
    if (!(req as ISocketPolicyRequest).storage.Principal.authenticated) {
      throw new AuthenticationFailed('sign in first');
    }
  }
}

@SocketController('chat')
@SocketPolicy(SignedIn)
export class ChatSocket extends BaseSocketController {
  @Autoinject()
  protected Chat: ChatService;

  @Autoinject()
  protected Hub: SocketHub;

  @Command('join', { schema: { type: 'object', required: ['room'], properties: { room: ROOM }, additionalProperties: false } })
  public async join(@Payload() req: { room: string }, @Connection() conn: ChatConnection) {
    conn.join(`room:${req.room}`);
    conn.data.rooms = [...new Set([...(conn.data.rooms ?? []), req.room])];
    this.Hub.to(`room:${req.room}`).emit('chat.presence', { room: req.room, joined: conn.user?.name });
    return { room: req.room, history: await this.Chat.history(req.room, 50) };
  }

  @Command('send', {
    schema: { type: 'object', required: ['room', 'text'], properties: { room: ROOM, text: { type: 'string', minLength: 1, maxLength: 2000 } }, additionalProperties: false },
    timeoutMs: 5_000,
  })
  public async send(@Payload() req: { room: string; text: string }, @Connection() conn: ChatConnection) {
    if (!conn.rooms.has(`room:${req.room}`)) {
      throw new Forbidden(`join ${req.room} first`);
    }
    return this.Chat.post(req.room, conn.user?.name ?? conn.principal.id, req.text);
  }

  @OnEvent('typing', { schema: { type: 'object', required: ['room'], properties: { room: ROOM } } })
  public async typing(@Payload() req: { room: string }, @Connection() conn: ChatConnection) {
    if (conn.rooms.has(`room:${req.room}`)) {
      this.Hub.to(`room:${req.room}`).emit('chat.activity', { room: req.room, user: conn.user?.name, typing: true });
    }
  }

  @OnDisconnect()
  public async left(@Connection() conn: ChatConnection) {
    // socket.io leaves the rooms before the disconnect hooks run; conn.data still has them
    for (const room of conn.data.rooms ?? []) {
      this.Hub.to(`room:${room}`).emit('chat.presence', { room, left: conn.user?.name });
    }
  }
}
```

3. Tell the server where the socket controllers are. Keep them out of `system.dirs.controllers`, which the http loader scans.

```ts
// src/config/sockets.ts
import { join } from 'node:path';

export default {
  http: {
    socket: {
      transports: ['websocket'],
    },
  },
  system: {
    dirs: {
      socketControllers: [join(process.cwd(), 'dist', 'sockets')],
    },
  },
};
```

4. Start the socket server before the http server listens. `SocketServer` attaches socket.io to the `@spinajs/http` server and builds the handler index once, so every controller must be loaded by then.

```ts sample
import { DI } from '@spinajs/di';
import { HttpServer } from '@spinajs/http';
import { SocketServer } from '@spinajs/http-socket';

export async function start() {
  const http = await DI.resolve(HttpServer);
  await DI.resolve(SocketServer);
  await http.start();
}
```

5. Connect from the client. A command name is `<prefix>.<name>`; `client.on()` receives the pushes and `client.emit()` sends an event.

```ts sample
import { SocketClient } from '@spinajs/http-socket-client';

interface ChatMessage {
  id: number;
  room: string;
  author: string;
  text: string;
  at: string;
}

export async function openSupportChat(token: string, clientId: string, show: (message: ChatMessage) => void): Promise<SocketClient> {
  const client = new SocketClient({ url: 'https://chat.example.com', clientId, auth: () => ({ token }) });

  client.on<ChatMessage>('chat.message', show);
  client.on<{ room: string; user?: string }>('chat.activity', ({ user }) => console.log(`${user} is typing`));

  const joined = await client.command<{ room: string; history: ChatMessage[] }>('chat.join', { room: 'support' }, { whenOffline: 'wait' });
  joined.history.forEach(show);

  client.emit('chat.typing', { room: 'support' });
  await client.command('chat.send', { room: 'support', text: 'My order 1042 has not arrived' });
  return client;
}
```

## How it works

```mermaid
sequenceDiagram
  participant A as Client A
  participant S as ChatSocket
  participant C as ChatService
  participant H as SocketHub
  participant B as Client B
  A->>S: cmd chat.send { room, text }
  S->>S: limits, principal check, SignedIn, schema
  S->>C: post(room, author, text)
  C->>H: to('room:support').emit('chat.message')
  H-->>A: evt chat.message
  H-->>B: evt chat.message
  S-->>A: reply (the stored message)
```

- `@SocketController('chat')` registers the class; `SocketHandlerRegistry.build()` indexes `chat.join`, `chat.send` and `chat.typing` when `SocketServer` resolves. A duplicate name or an orphan decorator stops the start.
- A command passes the [command pipeline](../04-command-pipeline.md): limits, the principal check, idempotency and ordering, the policies, the payload schema, then the handler. Its return value is the reply; a thrown error becomes a `SocketError` ([Error mapping](../05-error-mapping.md)).
- An event passes the size and rate limits, the principal check and the policies. Nothing is answered: a refusal or a throw is logged and dropped.
- Rooms are socket.io rooms. A client never joins one by itself: your command decides.

Details: [Socket controllers](../02-controllers.md), [Handler arguments](../03-handler-arguments.md) and [Rooms and server push](../07-rooms-and-push.md).

## Variations

- **One connection, or one user on every device.** `hub.toConnection(id).emit(...)` reaches one connection. Every authenticated connection joins `principal:<principalKey>`, so `hub.to(principalRoom(principalKey(principal)))` reaches all devices of a user ([Rooms and server push](../07-rooms-and-push.md#sockethub-push-to-a-principal-on-every-device)).
- **Remove someone.** `hub.disconnect(connectionId, 'removed_from_room')` sends `sys.disconnect { reason }`, then closes the connection; socket.io does not reconnect after it.
- **Work on every connect.** An `@OnConnect()` hook runs for every new connection. Read `conn.recovered` to skip what connection state recovery already restored (rooms, `conn.data`).
- **Several instances.** Set `http.socket.adapter` (for example the socket.io Redis adapter); `to()` then reaches connections on every instance ([Running several instances](../17-several-instances.md)).
- **A typed client.** Declare the commands and events once with `defineContract()` and bind it with `@SocketController('chat', { contract })`; the client uses `client.typed(contract)` ([Socket controllers](../02-controllers.md#server-enforced-contracts)).

## Pitfalls

- A command or event without `@SocketPolicy` or `@SocketAccess` is refused under the default `http.socket.access.default: 'deny'`. Put a policy on the class, so a new handler cannot be added open.
- Controllers are singletons shared by every connection. Keep per-connection state in `conn.data`, never in controller fields.
- `conn.rooms` is empty in an `@OnDisconnect` hook: socket.io has left the rooms. Keep what the hook needs in `conn.data`.
- A push name must match `[\w.:-]` and must not start with `sys.`, or `emit()` throws `InvalidArgument`. The client's lifecycle names (`state`, `failed`, `acked` ...) shadow server events of the same name: prefix pushes (`chat.message`).
- A controller imported after `SocketServer` resolved is never routed.

## See also

- [Socket server and HTTP host](../01-socket-server.md)
- [Rooms and server push](../07-rooms-and-push.md)
- [Limits](../13-limits.md)
- [`@spinajs/http-socket-client` events](../../http-socket-client/03-events.md)
- [Authorize socket commands with permissions](03-authorize-commands-with-permissions.md)
