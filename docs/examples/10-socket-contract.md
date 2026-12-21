# Socket contract

One TypeScript type that the socket server is checked against and the client is typed by. Packages: `@spinajs/http-socket-common`, `@spinajs/http-socket`, `@spinajs/http-socket-client`, `@spinajs/authn-http`.

## The code

```ts sample title="src/contract.ts"
import { defineContract } from '@spinajs/http-socket-common';

export type Docs = {
  commands: {
    'docs.open': [{ id: string }, { id: string; title: string; revision: number }];
  };
  events: {
    'docs.changed': { id: string; revision: number };
  };
};

export const DOCS = defineContract<Docs>('docs');
```

```ts sample title="src/sockets/docs.ts"
import { Authenticated } from '@spinajs/authn-http/socket';
import { BaseSocketController, Command, Payload, SocketController, SocketPolicy } from '@spinajs/http-socket';
import { DOCS } from '../contract.js';

@SocketController('docs', { contract: DOCS })
@SocketPolicy(Authenticated)
export class DocsSocket extends BaseSocketController {
  @Command('open')
  public async open(@Payload() req: { id: string }) {
    return { id: req.id, title: 'Release notes', revision: 3 };
  }
}
```

```ts sample title="src/client.ts"
import { SocketClient } from '@spinajs/http-socket-client';
import { DOCS } from './contract.js';

const docs = new SocketClient({ url: 'https://app.example.com', clientId: 'web-1' }).typed(DOCS);

const opened = await docs.command('docs.open', { id: 'release-notes' });
console.log(opened.title, opened.revision);
docs.on('docs.changed', (change) => console.log('now at', change.revision));
```

## What happens

1. `defineContract<Docs>('docs')` returns a marker that carries the type; at run time it is an empty object, safe in a browser bundle. Keep the contract in a module with no server imports.
2. `spinajs build` reads the contract, derives a JSON Schema for every payload and result, and writes them to the manifest.
3. With the manifest in `prefer` or `require` mode, the server checks `DocsSocket` against the contract at boot: in `require` a missing or incompatible handler fails the boot. Each incoming `docs.open` payload is validated before `open()` runs and answers `invalid_argument` when it does not match. `@SocketPolicy(Authenticated)` answers `unauthenticated` to a client that is not signed in: the handshake must carry the session cookie or a token in the `auth` option ([Principal sources](../http-socket/08-principal-sources.md)).
4. `typed(DOCS)` gives the client compile-time names and types: `docs.command('docs.open', …)` resolves to `{ id, title, revision }`, and a wrong name or payload does not compile.
5. `spinajs doctor` checks the same binding ahead of time (`SOCK001` to `SOCK006`).

## Next

- [Typed contracts](../http-socket-common/06-typed-contracts.md): commands, streams, events and client events.
- [Socket controllers](../http-socket/02-controllers.md): rooms, the hub, server-enforced contracts.
- [`@spinajs/http-socket-client`](../http-socket-client/README.md): reconnects, offline commands, authentication.
