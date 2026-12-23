# Describe socket messages through TypeScript types

The AsyncAPI document has no annotations of its own: every schema and extension comes from the types and decorators you already write. This recipe shows which part of a handler ends up where, so you can shape the document from the code.

## When to use

- Schema names in the document read like `NotesSocket_read_Payload` and you want names a client team understands.
- Clients need to know which commands are idempotent, ordered, time-limited, streamed or guarded.
- A command returns fewer fields to some callers, and the document must not promise every field.

## What you need

- Packages: `@spinajs/http-socket`, `@spinajs/asyncapi`, `@spinajs/cli`, `@spinajs/compiler`
- The generation steps of [Publish an AsyncAPI document](01-publish-an-asyncapi-document.md)
- For `@SocketAccess`: an authz setup, see [Policies and access](../../http-socket/10-policies-and-access.md)

## Steps

1. Name the types of payloads and results. A named interface, type alias or class becomes a schema under its own name. An inline type gets a generated name: `<Class>_<method>_Payload` for a payload, `<Class>_<method>_Result` for a result.
2. Return `AsyncIterable<T>` (an `async *` method) for a stream command. The reply message describes one item `T`.
3. Put delivery options on `@Command`. `idempotent`, `ordered` and `timeoutMs` become `x-idempotent`, `x-ordered` and `x-timeout-ms` on the command's `send` operation.
4. Guard a command with `@SocketAccess`, on the handler or on the class. The permissions become `x-authz-permission` on the `send` operation: the handler's own rule, else the class rule.
5. Add `fields: 'filter'` (or `'filter-rows'`) to a `@SocketAccess` when the server drops fields the caller may not read. The reply then gets an inline copy of the result schema with every property optional and marked `x-spina-fields: '<permission>'`.

```ts sample
import { ResourceNotFound } from '@spinajs/exceptions';
import { BaseSocketController, Command, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';

export interface NoteSummary {
  id: string;
  title: string;
}

export interface Note {
  id: string;
  title: string;
  body: string;
  ownerId: number;
}

export interface RenameNote {
  id: string;
  title: string;
}

const notes = new Map<string, Note>([['n1', { id: 'n1', title: 'Groceries', body: 'milk', ownerId: 7 }]]);

@SocketController('notes')
@SocketAccess('note:read')
export class NotesSocket extends BaseSocketController {
  @Command('rename', { idempotent: true, ordered: 'client', timeoutMs: 3000 })
  @SocketAccess('note:write')
  public async rename(@Payload() payload: RenameNote): Promise<NoteSummary> {
    const note = notes.get(payload.id)!;
    note.title = payload.title;
    return { id: note.id, title: note.title };
  }

  @Command('read')
  @SocketAccess('note:read', { fields: 'filter' })
  public async read(@Payload() payload: { id: string }): Promise<Note> {
    const note = notes.get(payload.id);
    if (!note) {
      throw new ResourceNotFound(`note ${payload.id} does not exist`);
    }
    return note;
  }

  @Command('list')
  public async *list(): AsyncIterable<NoteSummary> {
    for (const note of notes.values()) {
      yield { id: note.id, title: note.title };
    }
  }
}
```

The document for this controller has:

| Command | Request schema | Reply | `send` operation | `receive` operation |
| --- | --- | --- | --- | --- |
| `rename` | `RenameNote` | `NoteSummary` | `x-idempotent: true`, `x-ordered: client`, `x-timeout-ms: 3000`, `x-authz-permission: ['note:write']` | none |
| `read` | `NotesSocket_read_Payload` | inline copy of `Note`, properties optional, each with `x-spina-fields: 'note:read'` | `x-authz-permission: ['note:read']` | none |
| `list` | empty schema (no `@Payload`) | `NoteSummary` | `x-authz-permission: ['note:read']`, from the class | `x-spinajs-stream: true`, `x-spinajs-stream-frames: ['chunk', 'end', 'fail']` |

## How it works

`spinajs build` derives a JSON Schema from each `@Payload` parameter type and each return type (unwrapping `Promise`), and records the literal options of `@Command` and the permissions of `@SocketAccess` in the manifest. `manifestToAsyncApi` only copies what the manifest holds:

- `command.payload` and `command.result` give the `request` and `reply` messages;
- `command.options` gives the `x-idempotent`, `x-ordered` and `x-timeout-ms` extensions;
- the permissions of the handler's own `@SocketAccess`, or else the class's, give `x-authz-permission`;
- `fields` of the command's own `@SocketAccess`, or else the class's, marks the reply as redactable. The marker holds the rule's first permission.

The full table is in [How the manifest maps to the document](../README.md#how-the-manifest-maps-to-the-document).

## Variations

- **Several permissions.** `@SocketAccess(['note:read', 'note:admin'], { fields: 'filter' })` lists both in `x-authz-permission`; `x-spina-fields` holds `note:read`, the first one.
- **A redacted reply under a class rule.** `@SocketAccess('note:read', { fields: 'filter' })` on the class marks the reply of every command without its own `@SocketAccess`.
- **An error reply.** `manifestToAsyncApi(manifest, { ..., errorSchemaId })` adds an `error` message to every command; the CLI does not set it. See [Keep the document in step with the app](03-keep-the-document-in-step.md).
- **Queue messages.** The payload of a `@Job()` or `@Event()` class is the schema of its public fields; the framework fields of `QueueJob` and `QueueEvent` are left out.

## Pitfalls

- **Two rules, one shown.** When the class and the handler both have `@SocketAccess`, the server requires both, but `x-authz-permission` lists only the handler's. In the sample, a caller of `rename` needs `note:read` as well as `note:write`.
- **`@Access` on a socket handler.** That is the HTTP decorator of `@spinajs/authz-http`. It guards nothing on a socket, the build warns with `AUTHZ013`, and the document shows no permission. Use `@SocketAccess`.
- **An explicit payload schema is not in the document.** The request message is the schema derived from the TypeScript type. A schema given to `@Payload(schema)` or `@Command(name, { schema })` is what the server validates, but the document does not show it: keep the type and the schema in step.
- **Options computed at run time.** The build records the `@Command` options it can evaluate: literals and constants. An option built by a function call is not recorded (the build reports `CMP001`), and its extension is missing.
- **A redacted reply that may be `null`.** The marking walks `properties` and array `items` only. `Promise<Note | null>` with a named `Note` derives to `anyOf: [Note, null]`, which is copied without marks. Throw for a missing row, as `read` does, instead of returning `null`.
- **`--no-schemas`.** `spinajs build --no-schemas` derives no schemas, so every message payload is an empty schema. Build with schemas for the document.
- **Two types, one generated name.** Two inline types that produce the same name give a `SCH005` warning from the build. Name the types.

## See also

- [Socket controllers](../../http-socket/02-controllers.md): `@Command` options
- [Stream replies](../../http-socket/06-stream-replies.md)
- [Policies and access](../../http-socket/10-policies-and-access.md): `@SocketAccess` and `fields`
- [Typed contracts](../../http-socket-common/06-typed-contracts.md): the TypeScript form of the same socket API
- [Keep the document in step with the app](03-keep-the-document-in-step.md)
