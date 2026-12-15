# AUTHZ013

**`@Access` or `@Policy` on a socket controller.** Severity: warning. Reported by: `spinajs build`.

## What it finds

`@Access` or `@Policy` on a socket controller or handler. `@spinajs/http-socket` mounts neither.

## Why it matters

The decorator looks like a guard and checks nothing: the manifest records no guard for it, and the server never runs the check. Without a socket guard the server denies the command, which [AUTHZ003](AUTHZ003.md) reports in the same Example. The options of a socket entry point (`allowAnonymous`, `unfilteredInput`, `resource`) still come from the first of `@Access` and `@SocketAccess` in source order, so an `@Access` above a `@SocketAccess` can make the manifest stricter or looser than the run time. See [Socket controllers](../../http-socket/02-controllers.md).

## Example

```ts sample
// src/sockets/boards.ts
import { Access } from '@spinajs/authz-http';
import { BaseSocketController, Command, Payload, SocketController } from '@spinajs/http-socket';

export interface BoardCard {
  title: string;
}

@SocketController('boards')
@Access('board:write')
export class BoardsSocket extends BaseSocketController {
  @Command('add')
  public async add(@Payload() card: BoardCard): Promise<BoardCard> {
    return card;
  }
}
```

## Fix

Use the socket decorator:

```ts sample
// src/sockets/boards.ts
import { BaseSocketController, Command, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';

export interface BoardCard {
  title: string;
}

@SocketController('boards')
@SocketAccess('board:write')
export class BoardsSocket extends BaseSocketController {
  @Command('add')
  public async add(@Payload() card: BoardCard): Promise<BoardCard> {
    return card;
  }
}
```

Declare the permission in `authz.permissions` (`'board:write': {}`), or the check throws `UnknownPermission` when the command runs.

## Output

`spinajs build` prints the first line, `spinajs doctor` the second:

```text
warning AUTHZ013 src/sockets/boards.ts:9 @Access guards no socket handler: @spinajs/http-socket mounts @SocketAccess, so this check never runs here
error  AUTHZ003 src/sockets/boards.ts:11:3  socket command boards.add has no @SocketAccess or @SocketPolicy on it or on its class: the server denies it (no_policy).
```

## Related

- [AUTHZ003](AUTHZ003.md): a socket entry point without a policy.
- [All diagnostic codes](README.md).
