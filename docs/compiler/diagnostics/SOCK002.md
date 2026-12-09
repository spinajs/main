# SOCK002

**Handler payload accepts less than the contract.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A handler payload that accepts less than the contract lets a client send, for example a field the handler requires and the contract leaves optional, or a narrower type.

## Why it matters

With `system.manifest.mode: require` the server refuses to boot with such a handler. With `prefer` it logs a warning and still validates each incoming payload against the contract schema: a payload the contract allows passes that check, and the handler can then run without a field its type says is always there. The rules compare payloads as requests and results as responses, by derived schema structure; a side whose schema is missing or `x-explicit: 'partial'` is skipped. See [SOCK001-SOCK006 details](../doctor.md#sock001-sock006-details).

## Example

```ts sample
// src/sockets/comments.ts
import { BaseSocketController, Command, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';
import { defineContract } from '@spinajs/http-socket-common';

export interface CommentInput {
  text: string;
  tags?: string[];
}

export interface CommentRef {
  id: string;
}

export const commentsContract = defineContract<{ commands: { 'comments.add': [CommentInput, CommentRef] }; events: {} }>('comments.v1');

export class AddComment {
  public text: string;
  public pinned: boolean;
}

@SocketController('comments', { contract: commentsContract })
@SocketAccess('comments:write')
export class CommentsSocket extends BaseSocketController {
  @Command('add')
  public async add(@Payload() comment: AddComment): Promise<CommentRef> {
    return { id: comment.text };
  }
}
```

## Fix

Make the handler accept what the contract allows: here `pinned` is optional, and `tags` is declared as the contract has it:

```ts sample
// src/sockets/comments.ts
import { BaseSocketController, Command, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';
import { defineContract } from '@spinajs/http-socket-common';

export interface CommentInput {
  text: string;
  tags?: string[];
}

export interface CommentRef {
  id: string;
}

export const commentsContract = defineContract<{ commands: { 'comments.add': [CommentInput, CommentRef] }; events: {} }>('comments.v1');

export class AddComment {
  public text: string;
  public tags?: string[];
  public pinned?: boolean;
}

@SocketController('comments', { contract: commentsContract })
@SocketAccess('comments:write')
export class CommentsSocket extends BaseSocketController {
  @Command('add')
  public async add(@Payload() comment: AddComment): Promise<CommentRef> {
    return { id: comment.text };
  }
}
```

When the handler really needs the field, add it to the contract under a new contract id, so old clients are not refused.

## Output

```text
warning SOCK002  src/sockets/comments.ts:20:1  CommentsSocket: payload-mismatch: comments.add: comments.add.pinned is now required
```

## Related

- [SOCK003](SOCK003.md): a handler result that breaks what the contract promises.
- [Server-enforced contracts](../../http-socket/02-controllers.md#server-enforced-contracts).
- [All diagnostic codes](README.md).
