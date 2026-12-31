# `@spinajs/http-socket-common`

The wire protocol and the typed contracts that the WebSocket server, `@spinajs/http-socket`, and its client, `@spinajs/http-socket-client`, share. Use it for one module that types your commands, events and errors on both sides. It has no dependencies and runs in browsers and Node.

## Install

```sh
npm install @spinajs/http-socket-common
```

The server and the client both re-export everything from this package, so an app usually imports from one of them. Import from `@spinajs/http-socket-common` directly in a contract module that both sides share.

## Features

| Feature | What it does |
| --- | --- |
| [Wire protocol](01-wire-protocol.md) | See the frames of commands, events and streams, for a peer or test tool of your own |
| [Handshake](02-handshake.md) | See what a client sends on connect and why the server refuses it; add your own fields |
| [Frame guards and naming rules](03-frame-guards.md) | Check an untrusted frame, id, name or key as the server does |
| [Error codes and `SocketException`](04-error-codes.md) | Throw one of 13 codes on the server, tell on the client if a retry can help |
| [Custom socket exceptions](05-custom-socket-exceptions.md) | Write domain errors with a fixed code and choose what the client gets |
| [Typed contracts](06-typed-contracts.md) | Write one module that types the commands and events of both sides |
| [Contract helper types](07-contract-helper-types.md) | Type your own handlers, test fakes and wrappers from a contract |
| [Recipes](recipes/README.md) | A step-by-step guide to one contract for the server, the client and their errors |

## Quick start

```ts sample
import { SocketException, defineContract, type CommandPayload, type CommandResult } from '@spinajs/http-socket-common';

// contract.ts, imported by the server and the client
export type ChatContract = {
  commands: {
    'chat.send': [{ room: string; text: string }, { messageId: string }];
  };
  events: {
    'chat.message': { room: string; text: string; from: string };
  };
  clientEvents: {
    'chat.typing': { room: string };
  };
};

export const chatContract = defineContract<ChatContract>();

// a server handler typed by the contract
export async function send(payload: CommandPayload<ChatContract, 'chat.send'>): Promise<CommandResult<ChatContract, 'chat.send'>> {
  if (payload.text.length === 0) {
    throw new SocketException('invalid_argument', 'empty message', { details: { field: 'text' } });
  }
  return { messageId: `${payload.room}:${Date.now()}` };
}
```

## Not in this package

It does not open sockets: the server and the client packages do. It registers nothing in DI and reads no configuration.

## Extension points

The package has no DI services. It is extended by code and types:

| Extension point | Mechanism | Page |
| --- | --- | --- |
| App fields in the handshake | `Handshake` index signature, filled by the client's `auth` callback | [Handshake](02-handshake.md#app-fields-custom-handshake-data) |
| Custom protocol peers | Exported guards and constants (`isCommandRequest`, `WIRE_EVENTS`, ...) | [Frame guards](03-frame-guards.md#custom-peers-and-relays) |
| Domain exceptions | `class X extends SocketException`, override `toWire()` | [Custom socket exceptions](05-custom-socket-exceptions.md) |
| App contracts | A `type` that satisfies `ContractShape`, passed to `defineContract<C>()` | [Typed contracts](06-typed-contracts.md) |
| Typed wrappers | `CommandName<C>`, `CommandPayload<C, N>`, `ContractOf<T>`, ... | [Contract helper types](07-contract-helper-types.md) |

## Related packages

- [`@spinajs/http-socket`](../http-socket/README.md): the server; validates frames with these guards, maps errors to `SocketError` and checks `PROTOCOL_VERSION` on handshake.
- [`@spinajs/http-socket-client`](../http-socket-client/README.md): the client; sends these envelopes, rejects command promises with `SocketException` and types itself with `client.typed(contract)`.
- [`@spinajs/http-socket-example`](../http-socket-example/README.md): a runnable server and client sharing one contract.
