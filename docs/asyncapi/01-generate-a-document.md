# Generate a document

## With the command

```sh
spinajs build
spinajs generate:asyncapi --title "Notes" --doc-version 1.2.0 --server-url ws://localhost:4557
# AsyncAPI document written to asyncapi.json
```

| Option | Default | Meaning |
| --- | --- | --- |
| `-m, --manifest <path>` | `app.manifest.json` | Manifest to read |
| `-o, --out <path>` | `asyncapi.json` | File to write |
| `--title <title>` | the app name | `info.title` |
| `--doc-version <version>` | `1.0.0` | `info.version` (`--version` belongs to the root command) |
| `--server-url <url>` | none | Adds `servers.default`: the part before `://` becomes `protocol`, the rest `host` |

A socket controller served only by a registration (a manifest entry with `mountedBy`) is left out.

## Sample output

The `app-basic` fixture has a `ChatSocketController` with a `send` command and a stream command `history`, a `message` event, and two queue messages. Its document, with title `app-basic`, version `1.0.0` and `--server-url ws://localhost:4557`, is committed as `packages/asyncapi/test/__snapshots__/app-basic.asyncapi.json`; the test validates it with `@asyncapi/parser` and fails when the output differs. An excerpt:

```json
{
  "asyncapi": "3.0.0",
  "info": { "title": "app-basic", "version": "1.0.0", "x-spinajs-manifest-hash": "2aa41def89c2355f1d27cdbba0cfd74507ee88315c67b172bbd2c23e47c20795" },
  "servers": { "default": { "host": "localhost:4557", "protocol": "ws" } },
  "channels": {
    "queue/SendMailJob": {
      "address": "queue/SendMailJob",
      "messages": { "message": { "$ref": "#/components/messages/SendMailJob" } },
      "x-spinajs-kind": "job",
      "x-spinajs-routing": "queue.routing.SendMailJob"
    },
    "socket/chat/send": {
      "address": "socket/chat/send",
      "messages": {
        "request": { "$ref": "#/components/messages/chat.send.request" },
        "reply": { "$ref": "#/components/messages/chat.send.reply" }
      }
    }
  },
  "operations": {
    "chat.history.receive": {
      "action": "receive",
      "channel": { "$ref": "#/channels/socket~1chat~1history" },
      "messages": [{ "$ref": "#/channels/socket~1chat~1history/messages/reply" }],
      "x-spinajs-stream": true,
      "x-spinajs-stream-frames": ["chunk", "end", "fail"]
    },
    "chat.send.send": {
      "action": "send",
      "channel": { "$ref": "#/channels/socket~1chat~1send" },
      "messages": [{ "$ref": "#/channels/socket~1chat~1send/messages/request" }],
      "x-idempotent": true
    }
  }
}
```

## Library use

The options are an `AsyncApiOptions`, the result is an `AsyncApiDocument`: a plain object that you own.

```ts
import { readManifest } from '@spinajs/manifest';
import { manifestToAsyncApi } from '@spinajs/asyncapi';

const manifest = await readManifest('app.manifest.json');
const doc = manifestToAsyncApi(manifest, {
  title: 'Notes',
  version: '1.2.0',
  serverUrl: 'wss://notes.example.com',
  errorSchemaId: 'spinajs/app/SocketError',
});
```

### Add or override something

There is no hook in the generator. Change the code the manifest is built from ([Describe socket messages through TypeScript types](recipes/02-describe-messages-through-types.md)), or change the returned object before you write it:

```ts sample
import type { AsyncApiDocument } from '@spinajs/asyncapi';

export function addTeamInfo(doc: AsyncApiDocument): AsyncApiDocument {
  return {
    ...doc,
    info: { ...doc.info, description: 'Socket commands and jobs of the notes service.' } as AsyncApiDocument['info'],
    channels: {
      ...doc.channels,
      'socket/notes/changed': { address: 'socket/notes/changed', messages: { changed: { payload: { type: 'object' } } } },
    },
  };
}
```

Validate a changed document with `@asyncapi/parser`, as the [script of recipe 3](recipes/03-keep-the-document-in-step.md) does. To read other parts of the manifest in the same script, see [Tools over a manifest](../manifest/03-tools-over-a-manifest.md).

### Check for drift

`info.x-spinajs-manifest-hash` holds the hash of the manifest, so a committed document can be checked for drift in CI ([A CI recipe](../manifest/diff-and-ci.md#a-ci-recipe)).
