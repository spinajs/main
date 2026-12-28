# Share one typed contract between the server and the client

Declare every command, event and domain error of a socket API once, in a module both sides import. The client then cannot call a command that does not exist or send a payload of the wrong shape, the server's handlers are typed by the same declaration, and with the manifest on the server refuses payloads the contract does not allow.

## When to use

- A browser or Node client talks to your `@spinajs/http-socket` server and you want a renamed command or a changed payload to fail the build on both sides.
- Several teams or packages call one socket API and need a single place that says what it accepts and returns.
- The client must react to specific server refusals (a closed room, a lock) by their data, not by parsing messages.

## What you need

- Packages: `@spinajs/http-socket-common` (the contract module), `@spinajs/http-socket` (server), `@spinajs/http-socket-client` (client). The server and the client re-export everything from `@spinajs/http-socket-common`.
- A running socket server with its controllers folder listed in `system.dirs.socketControllers`; see [Socket server and HTTP host](../../http-socket/01-socket-server.md).
- For step 4: `@spinajs/cli` and `@spinajs/compiler` as dev dependencies, for `spinajs build` and `spinajs doctor`; see [spinajs doctor](../../compiler/doctor.md).

## Steps

1. Write the contract module. It imports only `@spinajs/http-socket-common`, which has no dependencies and runs in browsers, so the client bundle pulls in no server code. Declare the contract with `type`: an `interface` as a command or event map fails the `ContractShape` constraint. A domain error lives here too, with a recogniser the client can call.

```ts sample title="contract.ts"
import { SocketException, defineContract, type SocketError } from '@spinajs/http-socket-common';

export interface ChatLine {
  id: string;
  room: string;
  from: string;
  text: string;
  at: string;
}

export type ChatContract = {
  commands: {
    'chat.join': [{ room: string }, { room: string; online: number }];
    'chat.send': [{ room: string; text: string }, { id: string; at: string }];
    // a stream command: the client reads it with stream(), one ChatLine per item
    'chat.history': [{ room: string; limit: number }, AsyncIterable<ChatLine>];
  };
  events: {
    'chat.message': ChatLine;
    'chat.someone-typing': { room: string; who: string };
  };
  clientEvents: {
    'chat.typing': { room: string };
  };
};

export const chatContract = defineContract<ChatContract>();

export interface RoomClosedDetails {
  room: string;
  closedAt: string;
}

/** Thrown by the server. The client only ever sees a plain SocketException: recognise it with asRoomClosed(). */
export class RoomClosed extends SocketException {
  constructor(
    public readonly room: string,
    public readonly closedAt: Date,
  ) {
    super('failed_precondition', `room ${room} is closed`);
    this.name = 'RoomClosed';
  }

  public override toWire(): SocketError {
    const details: RoomClosedDetails = { room: this.room, closedAt: this.closedAt.toISOString() };
    return { ...super.toWire(), details };
  }
}

export function asRoomClosed(err: unknown): RoomClosedDetails | null {
  if (!(err instanceof SocketException) || err.code !== 'failed_precondition') {
    return null;
  }
  const details = err.details as Partial<RoomClosedDetails> | undefined;
  return typeof details?.room === 'string' && typeof details.closedAt === 'string' ? { room: details.room, closedAt: details.closedAt } : null;
}
```

2. Type the server's handlers by the contract and bind the controller to it. `CommandPayload`, `CommandResult` and `ClientEventPayload` read the types out of `ChatContract`, so a handler that returns the wrong shape fails to compile. `SocketHub.emit()` accepts any name and payload; a small `push()` built on `EventName` and `EventPayload` checks server pushes against the contract as well. A command with no policy is refused by default, hence `@SocketPolicy`.

```ts title="chat.socket.ts"
import { randomUUID } from 'node:crypto';
import { Autoinject } from '@spinajs/di';
import { AuthenticationFailed } from '@spinajs/exceptions';
import { BasePolicy } from '@spinajs/http';
import {
  BaseSocketController,
  Command,
  Connection,
  OnEvent,
  Payload,
  SocketConnection,
  SocketController,
  SocketHub,
  SocketPolicy,
  type ClientEventPayload,
  type CommandPayload,
  type CommandResult,
  type EventName,
  type EventPayload,
  type ISocketPolicyRequest,
} from '@spinajs/http-socket';
import { RoomClosed, chatContract, type ChatContract, type ChatLine } from './contract.js';

type ChatConnection = SocketConnection<Record<string, unknown>, { name: string }>;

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

const CLOSED = new Map<string, Date>([['archive', new Date('2026-01-01T00:00:00Z')]]);
const LINES: ChatLine[] = [];

@SocketController('chat', { contract: chatContract })
@SocketPolicy(SignedIn)
export class ChatSocket extends BaseSocketController {
  @Autoinject()
  protected Hub: SocketHub;

  @Command('join')
  public async join(@Payload() req: CommandPayload<ChatContract, 'chat.join'>, @Connection() conn: ChatConnection): Promise<CommandResult<ChatContract, 'chat.join'>> {
    const closedAt = CLOSED.get(req.room);
    if (closedAt) {
      throw new RoomClosed(req.room, closedAt);
    }
    conn.join(`room:${req.room}`);
    return { room: req.room, online: (await this.Hub.connectionsIn(`room:${req.room}`)).length };
  }

  @Command('send')
  public async send(@Payload() req: CommandPayload<ChatContract, 'chat.send'>, @Connection() conn: ChatConnection): Promise<CommandResult<ChatContract, 'chat.send'>> {
    const line: ChatLine = { id: randomUUID(), room: req.room, from: conn.user?.name ?? 'guest', text: req.text, at: new Date().toISOString() };
    LINES.push(line);
    this.push(req.room, 'chat.message', line);
    return { id: line.id, at: line.at };
  }

  @Command('history')
  public async *history(@Payload() req: CommandPayload<ChatContract, 'chat.history'>): AsyncGenerator<ChatLine> {
    yield* LINES.filter((line) => line.room === req.room).slice(-req.limit);
  }

  @OnEvent('typing')
  public async typing(@Payload() req: ClientEventPayload<ChatContract, 'chat.typing'>, @Connection() conn: ChatConnection) {
    this.push(req.room, 'chat.someone-typing', { room: req.room, who: conn.user?.name ?? 'guest' });
  }

  protected push<N extends EventName<ChatContract>>(room: string, name: N, payload: EventPayload<ChatContract, N>): void {
    this.Hub.to(`room:${room}`).emit(name, payload);
  }
}
```

   The prefix and the handler name make the full name: `@SocketController('chat')` with `@Command('join')` answers `chat.join`. The helper types do not check that link; the manifest check in step 4 does. An app with `@spinajs/authn-http` uses the `Authenticated` policy of `@spinajs/authn-http/socket` instead of `SignedIn`.

3. Use the same contract on the client. `client.typed(chatContract)` returns the same client seen through `ChatContract`: `command`, `stream`, `emit` and `on` take only names the contract declares, with their payload types, and the results come back typed. Register the listeners once, before the first join: the client keeps no event that arrives without a listener, and each `on()` adds one more.

```ts title="client.ts"
import { SocketClient, SocketException } from '@spinajs/http-socket-client';
import { asRoomClosed, chatContract } from './contract.js';

const client = new SocketClient({
  url: 'https://chat.example.com',
  clientId: 'web-4f1c2a',
  auth: () => ({ token: localStorage.getItem('token') ?? undefined }),
});

export const chat = client.typed(chatContract);

chat.on('chat.message', (line) => console.log(`${line.from}: ${line.text}`));
chat.on('chat.someone-typing', ({ who }) => console.log(`${who} is typing`));

export async function enterRoom(room: string): Promise<void> {
  try {
    const { online } = await chat.command('chat.join', { room });
    console.log(`${online} people in ${room}`);
  } catch (err) {
    const closed = asRoomClosed(err);
    if (closed) {
      console.log(`${closed.room} was closed on ${closed.closedAt}`);
      return;
    }
    if (err instanceof SocketException && err.retryable) {
      console.log(`try again in ${err.retryAfterMs ?? 1000} ms`);
      return;
    }
    throw err;
  }

  for await (const line of chat.stream('chat.history', { room, limit: 50 })) {
    console.log(`${line.from}: ${line.text}`);
  }
}

export async function say(room: string, text: string): Promise<string> {
  chat.emit('chat.typing', { room });
  const sent = await chat.command('chat.send', { room, text });
  return sent.id;
}
```

   A message sent while the room is being joined can arrive both as an event and in the history; `line.id` tells that it is the same one.

   Each of these lines fails to compile:

```ts
await chat.command('chat.sned', { room: 'a', text: 'x' }); // no such command
await chat.command('chat.send', { room: 'a' }); // 'text' is missing
chat.emit('chat.message', { room: 'a' }); // a server event, not a client event
```

4. Make the server enforce the contract at runtime. Types protect only clients built against the contract; anything else can still send frames. Build the manifest, check the binding, and boot with a manifest mode other than `off`:

```bash
spinajs build        # records chatContract and derives a payload schema for every name
spinajs doctor       # SOCK001: a contract name with no handler; SOCK002/SOCK003: payload or result mismatches
SPINAJS_MANIFEST_MODE=require npm start   # or system.manifest.mode in the app config
```

   With `require`, `SocketServer` matches `ChatSocket` to its manifest entry at boot and fails if a handler is missing or incompatible. Each `chat.*` command and client event payload is then validated against the contract schema before the handler runs; a bad one answers `invalid_argument` with `details: { errors, total }`.

## How it works

- `defineContract<ChatContract>()` returns `{ kind: 'socket-contract' }`. The type rides on it and nothing but an explicit id exists at runtime, so the marker is free in a browser bundle. See [Typed contracts](../06-typed-contracts.md).
- The helper types (`CommandPayload`, `EventName`, ...) resolve names and payloads from the contract type; the typed client of `@spinajs/http-socket-client` is built on the same helpers. See [Contract helper types](../07-contract-helper-types.md).
- A thrown `RoomClosed` reaches the server's `SocketErrorMapper`, which finds no mapping for `RoomClosed` and falls back to `SocketException`, whose mapping calls `toWire()`. The client rebuilds a plain `SocketException` with `SocketException.fromWire()`, which is why it checks `code` and `details` and never `instanceof RoomClosed`. See [Custom socket exceptions](../05-custom-socket-exceptions.md).
- Runtime enforcement comes from the manifest, not from the marker: `spinajs build` reads `defineContract<C>()`, writes the derived schemas to `manifest.socketContracts`, and `@SocketController(prefix, { contract })` binds the controller to that entry. See [Server-enforced contracts](../../http-socket/02-controllers.md#server-enforced-contracts).

## Variations

- **Contract in its own package.** Put `contract.ts` in a package that both the server app and the client app depend on. Give the contract an explicit, unique id, `defineContract<ChatContract>('chat')`, unless that package ships a manifest fragment; otherwise `spinajs build` reports SOCK004 and the controller stays unbound. Without an id the compiler names it `<package>:<VARIABLE>`.
- **`prefer` instead of `require`.** `SPINAJS_MANIFEST_MODE=prefer` logs a warning for what it cannot verify and keeps the server up, but enforces nothing it could not check, including when the manifest file is missing. Use `require` where the contract is a security boundary.
- **Hide names from the rest of the client.** Wrap `chat` in a class with `join(room)` and `send(room, text)` methods, as shown in [Typed contracts of the client](../../http-socket-client/07-typed-contracts.md#typedsocketclient-wrap-it-in-a-domain-api).
- **Test UI code without a server.** Build a fake client from the same contract with the helper types; [Contract helper types](../07-contract-helper-types.md#typed-wrapper-custom-implementation) has a complete one.
- **Several contracts.** Split a large API into one contract per feature and call `client.typed()` once for each; every typed view shares the one connection.

## Pitfalls

- `interface Commands { ... }` used as the `commands` map does not satisfy `ContractShape`; declare the maps as type literals or `type` aliases.
- A contract without `clientEvents` makes `emit()` accept no name at all. Declare the client events you need.
- With `system.manifest.mode` `off` (the default) the `{ contract }` option does nothing and payloads are not validated against the contract. Either turn the manifest on or give each `@Command` its own `schema`.
- `spinajs build --no-schemas` writes contracts without payload schemas: `require` then fails the boot. Rebuild the manifest after every contract change. With an older manifest `require` fails the boot only when a handler it lists is gone or the contract id differs. It does not notice a changed payload type, which is still checked against the old schema, or a new command, whose payload is not checked against the contract.
- Extend `SocketException` for a domain error, not a spinajs exception (`Forbidden`, `ResourceNotFound`, ...): the mapping of that exception sends its code and message and drops your fields.
- A plain `command()` on a stream command such as `chat.history` type-checks but is refused at runtime with `failed_precondition`; read stream commands with `stream()`.

## See also

- [Typed contracts](../06-typed-contracts.md)
- [Contract helper types](../07-contract-helper-types.md)
- [Error codes and `SocketException`](../04-error-codes.md)
- [Socket controllers](../../http-socket/02-controllers.md)
- [Rooms and server push](../../http-socket/07-rooms-and-push.md)
- [Typed contracts of the client](../../http-socket-client/07-typed-contracts.md)
- [Errors and retries](../../http-socket-client/08-errors-and-retries.md)
