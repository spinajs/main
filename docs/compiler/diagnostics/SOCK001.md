# SOCK001

**Socket contract without a handler.** Severity: error. Reported by: `spinajs doctor`.

## What it finds

A socket controller bound to a contract (`@SocketController(prefix, { contract })`) that has no `@Command` or `@OnEvent` for a name the contract declares, or whose bound contract is not in the manifest.

## Why it matters

A client typed from the contract sends the missing command and gets no handler. With `system.manifest.mode: require` the server refuses to boot with such a controller; with `prefer` it logs a warning. See [Server-enforced contracts](../../http-socket/02-controllers.md#server-enforced-contracts).

## Example

```ts sample
// src/sockets/notes.ts
import { BaseSocketController, Command, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';
import { defineContract } from '@spinajs/http-socket-common';

export interface NoteInput {
  text: string;
}

export interface NoteRef {
  id: string;
}

export type NotesContract = {
  commands: {
    'notes.add': [NoteInput, NoteRef];
    'notes.remove': [NoteRef, NoteRef];
  };
  events: {};
};

export const notesContract = defineContract<NotesContract>('notes.v1');

@SocketController('notes', { contract: notesContract })
@SocketAccess('notes:write')
export class NotesSocket extends BaseSocketController {
  @Command('add')
  public async add(@Payload() note: NoteInput): Promise<NoteRef> {
    return { id: note.text };
  }
}
```

## Fix

Add the handler. When the command is gone for good, remove it from the contract and give the contract a new id, since clients built on the old one still send it:

```ts sample
// src/sockets/notes.ts
import { BaseSocketController, Command, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';
import { defineContract } from '@spinajs/http-socket-common';

export interface NoteInput {
  text: string;
}

export interface NoteRef {
  id: string;
}

export type NotesContract = {
  commands: {
    'notes.add': [NoteInput, NoteRef];
    'notes.remove': [NoteRef, NoteRef];
  };
  events: {};
};

export const notesContract = defineContract<NotesContract>('notes.v1');

@SocketController('notes', { contract: notesContract })
@SocketAccess('notes:write')
export class NotesSocket extends BaseSocketController {
  @Command('add')
  public async add(@Payload() note: NoteInput): Promise<NoteRef> {
    return { id: note.text };
  }

  @Command('remove')
  public async remove(@Payload() note: NoteRef): Promise<NoteRef> {
    return note;
  }
}
```

## Output

```text
error   SOCK001  src/sockets/notes.ts:22:1  NotesSocket: handler-missing: NotesSocket has no @Command for notes.remove declared by contract notes.v1
```

## Related

- [SOCK001-SOCK006 details](../doctor.md#sock001-sock006-details) in `spinajs doctor`.
- [Typed contracts](../../http-socket-common/06-typed-contracts.md).
- [All diagnostic codes](README.md).
