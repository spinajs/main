# Run the notes example and adapt it

`@spinajs/http-socket-example` is a small notes server with its client: commands, a room push, a resumable stream and binary blobs on one WebSocket connection. Run it, drive it from your own script, add a command, then swap the demo parts for real ones.

## When to use

- You start a WebSocket feature on SpinaJS and want a working server and client to read and change.
- You want to see a room push, a stream reply or a refused handshake on a real connection before you write your own.

## What you need

- A checkout of the SpinaJS monorepo and Node 24.11 or later. The example is private and never published: it runs only inside the monorepo.
- Packages used by the samples: `@spinajs/http-socket-example`, `@spinajs/http-socket`, `@spinajs/http-socket-client`, `@spinajs/http-socket-common`, `@spinajs/di`.
- The two demo tokens `alice-token` and `bob-token`; see [Principal source](../05-principal-source.md).

## Steps

1. Build the workspace, then compile and start the example.

```sh
npm run build
cd packages/http-socket-example
npm run compile
npm start                    # node lib/main.js
node lib/main.js --verbose   # the same, with logs on the console
```

`main.ts` starts the server on a free port, connects as alice, opens the `welcome` document, reads its snapshot and stores a blob:

```text
opened welcome v1 as alice, 20 chunks
snapshot v1: 100 notes
blob e997afd18e5f: hello blob
```

2. Run the end-to-end tests. They cover the refused handshake, payload validation, the stream with small and default credit windows, resume after a dropped connection, the room push and binary blobs.

```sh
cd packages/http-socket-example
npx ts-mocha -p tsconfig.json test/example.test.ts
```

3. Drive the server from your own script. `startNotesServer()` returns the URL and socket.io path; `connectNotes()` builds a typed client signed in with a demo token. Here bob follows the `welcome` document and receives alice's edit as a `notes.changed` push.

```ts sample
import { connectNotes } from '@spinajs/http-socket-example/lib/client.js';
import { startNotesServer } from '@spinajs/http-socket-example/lib/server.js';

async function editTogether(): Promise<void> {
  const server = await startNotesServer();
  const alice = connectNotes(server.url, server.path, 'alice-token');
  const bob = connectNotes(server.url, server.path, 'bob-token');

  try {
    // subscribe before the command that joins the room, so no push is missed
    const pushed = new Promise<string>((resolve) => {
      bob.once('notes.changed', (change) => resolve(`${change.by} set ${change.entity.id} to "${change.entity.text}" (v${change.version})`));
    });
    await bob.command('notes.open', { docId: 'welcome' }, { whenOffline: 'wait' });

    const { version } = await alice.command('notes.edit', { docId: 'welcome', entity: { id: 'welcome-0', text: 'Read me first' } }, { whenOffline: 'wait' });
    console.log(`alice saved v${version}`);
    // alice saved v2
    console.log(await pushed);
    // alice set welcome-0 to "Read me first" (v2)
  } finally {
    await alice.close();
    await bob.close();
    await server.close();
  }
}

void editTogether();
```

4. Add a command of your own. Write a new controller instead of editing `NotesSocket`, guard it with the example's `SignedIn` policy, and widen the contract so the client call is typed. The controller registers when its module loads, so `startNotesServer()` serves `notes.stats` next to the example's commands.

```ts sample
import { Autoinject } from '@spinajs/di';
import { BaseSocketController, Command, Payload, SocketController, SocketPolicy } from '@spinajs/http-socket';
import { SocketClient } from '@spinajs/http-socket-client';
import { defineContract } from '@spinajs/http-socket-common';
import type { NotesContract } from '@spinajs/http-socket-example/lib/contract.js';
import { SignedIn } from '@spinajs/http-socket-example/lib/notes.socket.js';
import { startNotesServer } from '@spinajs/http-socket-example/lib/server.js';
import { NotesStore } from '@spinajs/http-socket-example/lib/store.js';

type StatsNotes = {
  commands: NotesContract['commands'] & {
    'notes.stats': [{ docId: string }, { notes: number; version: number }];
  };
  events: NotesContract['events'];
  clientEvents: Record<string, never>;
};

const statsNotes = defineContract<StatsNotes>();

const StatsSchema = { type: 'object', required: ['docId'], properties: { docId: { type: 'string', minLength: 1, maxLength: 64 } }, additionalProperties: false };

@SocketController('notes')
@SocketPolicy(SignedIn)
export class NotesStatsSocket extends BaseSocketController {
  @Autoinject()
  protected Store: NotesStore;

  @Command('stats', { schema: StatsSchema })
  public async stats(@Payload() req: StatsNotes['commands']['notes.stats'][0]) {
    const doc = this.Store.doc(req.docId);
    return { notes: doc.entities.length, version: doc.version };
  }
}

async function main(): Promise<void> {
  const server = await startNotesServer();
  const client = new SocketClient({ url: server.url, path: server.path, clientId: 'stats-cli', auth: () => ({ token: 'alice-token' }) });
  const notes = client.typed(statsNotes);

  try {
    const stats = await notes.command('notes.stats', { docId: 'welcome' }, { whenOffline: 'wait' });
    console.log(`${stats.notes} notes at v${stats.version}`);
    // 100 notes at v1
  } finally {
    await notes.close();
    await server.close();
  }
}

void main();
```

5. Replace the demo parts before anything real connects to it. Each part has its own page with a complete replacement:

| To change | In the example | Replace with | Page |
| --- | --- | --- | --- |
| Commands and pushes | `NotesContract` | Your own `type` contract shared by server and client | [Notes contract](../01-notes-contract.md#contract-add-a-command) |
| Sign-in | `DemoTokenSource`, two fixed tokens | `AuthnCredentialSource` (built into `@spinajs/http-socket`) or the session-cookie source of `@spinajs/authn-http/socket` | [Principal source](../05-principal-source.md) |
| State | `NotesStore`, in memory, one process | A subclass registered with `DI.register(MyStore).as(NotesStore)` | [Notes store](../09-notes-store.md#notesstore-custom-implementation) |
| `http.socket` settings | `NotesConfiguration`, set in code | Overrides passed as `startNotesServer({ socket })`, or your app's configuration files | [Configuration source](../03-configuration-source.md) |
| HTTP server | `NotesHttpHost`, a plain node server | Nothing on `@spinajs/http`: the default `HttpServerHost` uses that app's server | [HTTP host](../04-http-host.md) |

## How it works

Importing `server.js` loads `auth.js` and `notes.socket.js`; their decorators register the principal source and both controllers in DI. `startNotesServer()` clears the DI cache, installs `NotesConfiguration`, resolves `SocketServer`, which builds the command registry from every registered controller, and listens on `127.0.0.1`. Registrations survive the cache reset, so a controller or store you register before the call is part of the next server. The full sequence is in [Server startup](../02-server-startup.md).

## Variations

- Fixed port and logs: `startNotesServer({ port: 8080, verbose: true })`. Without `port` the server takes a free one and reports it in `url`.
- Tune the socket layer per run: `startNotesServer({ socket: { streams: { maxCredits: 4 } } })`. The overrides merge one level deep over the example's `http.socket` settings, so `auth.required` stays on.
- Plain HTTP next to the socket: `NotesHttpHost` answers `GET /health` with `{"status":"ok"}`; any request outside the socket.io path reaches its handler.
- Read a large document in chunks with resume after a dropped connection: `loadSnapshot()`; see [Snapshot stream and resume](../07-snapshot-stream.md).

## Pitfalls

- A command with no `@SocketPolicy` or `@SocketAccess` is refused with code `forbidden`: `http.socket.access.default` is `'deny'`. Guard every new controller, as `NotesStatsSocket` does with `SignedIn`.
- A handshake with an unknown token is refused, because `http.socket.auth.required` is `true` in the example. The client gets an `auth_required` event with code `unauthenticated`; listen for it with `on('auth_required', ...)`.
- Register a replacement store or host after importing `server.js`, so it is the last registration under its token. `Configuration` is the exception: `startNotesServer()` registers `NotesConfiguration` on every call.
- One notes server per process: a second `startNotesServer()` closes the first one.
- Declare contract maps as `type`, never `interface`; an interface does not fit `defineContract()`.
- The example is **not** a storage or deployment design: documents live in one process's memory, and every document id a client opens is created on read.

## See also

- [Socket controllers](../06-socket-controllers.md): schemas, rooms and the `notes.changed` push.
- [Notes client](../10-notes-client.md): `connectNotes()` options for reconnects, timeouts and a stable `clientId`.
- [`@spinajs/http-socket`](../../http-socket/README.md): every decorator, access rules, limits and shutdown.
- [`@spinajs/http-socket-client`](../../http-socket-client/README.md): reconnect, durable commands, streams and errors.
