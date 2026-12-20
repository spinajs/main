# Publish an AsyncAPI document for your socket and queue API

Write socket commands, socket events and queue messages as you normally do, then turn the app manifest into one AsyncAPI 3.0 file. Front-end teams, other services and API tools read the file instead of your source.

## When to use

- A client team needs the names and payloads of your socket commands without reading your controllers.
- Another service consumes your queue events and jobs and needs their payload shape.
- You want one reviewed file that lists every message-based entry point of the app.

## What you need

- Packages: `@spinajs/asyncapi`, `@spinajs/cli` and `@spinajs/compiler` as dev dependencies; `@spinajs/http-socket`, `@spinajs/authn-http` and `@spinajs/queue` in the app.
- Socket controllers in a folder listed in `system.dirs.socketControllers` ([Socket configuration](../../http-socket/15-configuration.md)).
- A compiled app: `spinajs build` reads `lib/config`, not `src/config`.

```bash
npm install --save-dev @spinajs/asyncapi @spinajs/cli @spinajs/compiler
```

## Steps

1. Write a socket controller. Give payloads and results named types: a named type becomes a schema of the same name in the document.

```ts sample
// src/socket/notes.ts
import { Authenticated } from '@spinajs/authn-http/socket';
import { BaseSocketController, Command, OnEvent, Payload, SocketController, SocketPolicy } from '@spinajs/http-socket';

export interface Note {
  id: string;
  title: string;
  body: string;
}

export interface AddNote {
  title: string;
  body: string;
}

@SocketController('notes')
@SocketPolicy(Authenticated)
export class NotesSocket extends BaseSocketController {
  @Command('add', { idempotent: true, timeoutMs: 5000 })
  public async add(@Payload() payload: AddNote): Promise<Note> {
    return { id: 'n-1', ...payload };
  }

  // a stream command: the client receives the notes one by one
  @Command('recent')
  public async *recent(@Payload() payload: { limit: number }): AsyncIterable<Note> {
    for (let i = 0; i < payload.limit; i++) {
      yield { id: `n-${i}`, title: 'Groceries', body: 'milk, bread' };
    }
  }

  @OnEvent('typing')
  public typing(@Payload() payload: { noteId: string }): void {
    void payload;
  }
}
```

2. Write the queue messages. The public fields of a `@Job()` or `@Event()` class are the payload the document shows.

```ts sample
// src/queue/messages.ts
import { Event, Job, QueueEvent, QueueJob } from '@spinajs/queue';

@Event()
export class NoteAdded extends QueueEvent {
  public NoteId: string;
  public Title: string;
}

@Job()
export class ExportNotesJob extends QueueJob {
  public UserId: number;
  public Format: 'pdf' | 'md';

  public async execute(): Promise<string> {
    return `exports/${this.UserId}.${this.Format}`;
  }
}
```

3. Compile the app, build the manifest, and generate the document. Run every command from the app folder.

```bash
npm run build
npx spinajs build
npx spinajs generate:asyncapi --title "Notes" --doc-version 1.2.0 --server-url ws://localhost:4557
# AsyncAPI document written to asyncapi.json
```

4. Read the result. For the two files above, `asyncapi.json` holds these channels and operations:

| Channel | Messages | Operations |
| --- | --- | --- |
| `socket/notes/add` | `request` (`AddNote`), `reply` (`Note`) | `notes.add.send` with `x-idempotent: true` and `x-timeout-ms: 5000`, `notes.add.receive` |
| `socket/notes/recent` | `request` (`NotesSocket_recent_Payload`), `reply` (`Note`) | `notes.recent.send`, `notes.recent.receive` with `x-spinajs-stream: true` |
| `socket/notes/events/typing` | `event` (`NotesSocket_typing_Payload`) | `notes.events.typing.receive` |
| `queue/NoteAdded` | `message` (`NoteAdded`) | `queue.NoteAdded.send` |
| `queue/ExportNotesJob` | `message` (`ExportNotesJob`) | `queue.ExportNotesJob.send` |

A queue channel also carries `x-spinajs-kind` (`event` or `job`) and `x-spinajs-routing: queue.routing.<className>`: the broker channel comes from configuration at run time, so the document names the key that holds it. `--server-url ws://localhost:4557` adds `servers.default` with `protocol: ws` and `host: localhost:4557`. `info.x-spinajs-manifest-hash` holds the hash of the manifest the document came from.

## How it works

`spinajs build` analyses the compiled app and writes `app.manifest.json`: every socket controller with its commands and events, every queue message, and a JSON Schema for each payload and result type. `generate:asyncapi` reads that file and calls `manifestToAsyncApi(manifest, { title, version, serverUrl })`, a pure function: the same manifest and options always give the same text.

Channels are named after the transport (`socket/<prefix>/<command>`, `socket/<prefix>/events/<event>`, `queue/<className>`). The schemas are copied into `components.schemas` without `$id`, `$schema` and `x-*` keys. The full mapping is in [How the manifest maps to the document](../README.md#how-the-manifest-maps-to-the-document).

## Variations

- **Another file name or manifest.** `-o, --out <path>` sets the output (default `asyncapi.json`), `-m, --manifest <path>` the input (default `app.manifest.json`).
- **Title from the app.** Without `--title` the title is `app.name` from the manifest. Without `--doc-version` the version is `1.0.0`.
- **Workflow signals.** A `@Workflow` class of `@spinajs/workflow` whose `run()` calls `waitForEvent()` with a literal name adds a `workflow/<name>/<signal>` channel with a `workflow.<name>.<signal>.send` operation. Its message has an empty payload schema.
- **From code.** Call `manifestToAsyncApi` yourself to add an error reply to every command: see [Keep the document in step with the app](03-keep-the-document-in-step.md).

## Pitfalls

- **A controller outside the socket dirs is missing.** A socket controller that `system.dirs.socketControllers` does not load gets `mountedBy` in the manifest (and a `CMP006` warning from the build), and the document leaves it out. Fix the dirs, then rebuild.
- **A stale `lib/`.** The build reads the compiled app. Run `npm run build` before `spinajs build`, or the document describes the previous code.
- **A missing output folder.** `generate:asyncapi` does not create folders: `--out docs/api/asyncapi.json` fails when `docs/api` does not exist.
- **`--version` is taken.** It belongs to the root `spinajs` command; use `--doc-version`.
- **Pushes from the server are not listed.** The document covers `@Command` and `@OnEvent` handlers, queue messages and workflow signals. Messages the server pushes to rooms or connections, and HTTP routes, are not in it (HTTP routes go to [`@spinajs/openapi`](../../openapi/README.md)).

## See also

- [`@spinajs/asyncapi`](../README.md)
- [Socket controllers](../../http-socket/02-controllers.md)
- [Notify several services with one event](../../queue/recipes/02-broadcast-an-event.md)
- [Command reference: `generate:asyncapi`](../../cli/08-command-reference.md#generateasyncapi)
- [Describe socket messages through TypeScript types](02-describe-messages-through-types.md)
