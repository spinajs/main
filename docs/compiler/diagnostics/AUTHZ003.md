# AUTHZ003

**Socket entry point without a policy.** Severity: error / warning. Reported by: `spinajs doctor`. A warning with `--config` when `http.socket.access.default` is `'allow'`.

## What it finds

A socket command or event with no `@SocketAccess`, `@SocketPolicy` or `@SocketPolicyGroup` on it or on its class.

## Why it matters

The server denies such a command (`no_policy`): a client that sends it gets an error and the handler never runs. With `http.socket.access.default: 'allow'` it runs for every connected client instead, which is why the finding is then a warning. Doctor sees that setting only with `--config`. Unlike the other `AUTHZ` rules, this one covers every package, since the server denies an unguarded socket entry wherever it is declared. See [the doctor's AUTHZ details](../doctor.md#authz001-authz009-details).

## Example

```ts sample
// src/sockets/chat.ts
import { BaseSocketController, Command, Payload, SocketController } from '@spinajs/http-socket';

export interface ChatMessage {
  text: string;
}

@SocketController('chat')
export class ChatSocket extends BaseSocketController {
  @Command('send')
  public async send(@Payload() message: ChatMessage): Promise<ChatMessage> {
    return message;
  }
}
```

## Fix

Guard the command, or the whole controller:

```ts sample
// src/sockets/chat.ts
import { BaseSocketController, Command, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';

export interface ChatMessage {
  text: string;
}

@SocketController('chat')
@SocketAccess('chat:send')
export class ChatSocket extends BaseSocketController {
  @Command('send')
  public async send(@Payload() message: ChatMessage): Promise<ChatMessage> {
    return message;
  }
}
```

Declare the permission in `authz.permissions` (`'chat:send': {}`), or the check throws `UnknownPermission` when the command runs.

## Output

```text
error   AUTHZ003 src/sockets/chat.ts:9:3  socket command chat.send has no @SocketAccess or @SocketPolicy on it or on its class: the server denies it (no_policy).
```

## Related

- [AUTHZ013](AUTHZ013.md): `@Access` or `@Policy` on a socket controller, which guards nothing.
- [Socket controllers](../../http-socket/02-controllers.md).
- [All diagnostic codes](README.md).
