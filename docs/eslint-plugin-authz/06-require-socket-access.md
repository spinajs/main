# The `require-socket-access` rule

`@spinajs/authz/require-socket-access` reports a socket command or event (`@Command`, `@OnEvent`) that has no `@SocketAccess`, `@SocketPolicy` or `@SocketPolicyGroup` on it or on its class. Rule type: `problem`. It reads the syntax tree only, so it needs no type information. `configs.recommended` sets it to `error`. It is the edit-time twin of the socket server's default deny and of `spinajs doctor` AUTHZ003 ([AUTHZ003](../compiler/diagnostics/AUTHZ003.md)).

**Why it matters.** Under `http.socket.access.default: 'deny'`, the default, the server refuses such a handler: a command answers `forbidden` with reason `no_policy`, an event is dropped ([Policies and `@SocketAccess`](../http-socket/10-policies-and-access.md)). The controller compiles and the first client call fails. The rule reports it in the editor.

## How it works

The rule visits every class method (`MethodDefinition`).

1. **Handler.** The method needs a decorator named `Command` or `OnEvent`, written `@Command`, `@Command(...)` or `@ns.Command(...)`. `@OnConnect` and `@OnDisconnect` are not checked: policies never run for them.
2. **Guard on the method.** `@SocketAccess`, `@SocketPolicy` or `@SocketPolicyGroup` (same three forms), plus the names in `guardDecorators`, ends the check.
3. **Guard on the class.** The same decorators on the class declaration or class expression that holds the method end the check.
4. **Report.** Otherwise the method name is reported as `unguardedHandler`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `guardDecorators` | `string[]` | `[]` | unique, non-empty names | Decorator names that also guard a socket handler, such as your own wrapper around `@SocketPolicy`. `SocketAccess`, `SocketPolicy` and `SocketPolicyGroup` are built in. |

```js
rules: { '@spinajs/authz/require-socket-access': ['error', { guardDecorators: ['SignedInSocket'] }] }
```

## Messages

| Message id | Reported on | Text |
| --- | --- | --- |
| `unguardedHandler` | The method name | `{{controller}}.{{method}} is a socket {{kind}} with no @SocketAccess or @SocketPolicy on it or on its class: the server denies it (no_policy).` `{{kind}}` is `command` or `event`. |

## Important behaviour

- **Decorators are matched by name.** A renamed import (`import { SocketPolicy as Guard }`) is not seen; list `Guard` in `guardDecorators`. A method decorator named `Command` or `OnEvent` from another library is checked too.
- **A guard on a base class is not seen.** The rule reads one class at a time. A handler declared on an abstract base is reported there unless the handler itself has a guard; guards on a handler travel with it to every subclass. `spinajs doctor` (AUTHZ003) follows inheritance.
- **`http.socket.access.default: 'allow'` does not silence the rule.** That setting is for an app still adding policies and is removed in 5.0. Switch the rule off by `files` where unguarded handlers are intended, as this repository does for its socket test suites (`packages/*/test/**`).
- **Suppress one handler** with `// eslint-disable-next-line @spinajs/authz/require-socket-access`, only when a guard the rule cannot see covers it (a base class), with the reason after `--`.

## Examples

| Code | Result |
| --- | --- |
| `class S { @Command('open') @SocketAccess('doc:read') open() {} }` | Not reported. |
| `@SocketPolicy(SignedIn) class S { @Command('a') a() {} @OnEvent('b') b() {} }` | Not reported: the class guards every handler. |
| `class S { @Command() @SocketPolicyGroup(group) a() {} }` | Not reported. |
| `class S { @OnConnect() hello() {} }` | Not reported: connection hooks run no policies. |
| `@SocketController('s') class S { @Command('open') open() {} }` | Reported as `S.open`, a command. |
| `class S { @OnEvent('seen') seen() {} }` | Reported as `S.seen`, an event. |

A controller that passes: the class lets every signed-in connection in, and one command also checks a permission on the document it names.

```ts sample
import { Authenticated } from '@spinajs/authn-http/socket';
import { BaseSocketController, Command, OnEvent, Payload, SocketAccess, SocketController, SocketPolicy, fromPayload } from '@spinajs/http-socket';

@SocketController('docs')
@SocketPolicy(Authenticated)
export class DocsSocket extends BaseSocketController {
  @Command('recent')
  public async recent() {
    return [];
  }

  @Command('get', { schema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } })
  @SocketAccess('doc:read', { resource: fromPayload('id', 'doc') })
  public async get(@Payload() req: { id: string }) {
    return { id: req.id };
  }

  @OnEvent('seen')
  public async seen(@Payload() _at: { id: string }) {}
}
```

## Related

- [Policies and `@SocketAccess`](../http-socket/10-policies-and-access.md): the default deny, `@SocketPolicy` and `@SocketAccess`.
- [Fix what the authz rules report](recipes/02-fix-what-the-rules-report.md): the fix for each finding.
- [Flat config setup](01-flat-config-setup.md): turn the rule on and set `guardDecorators`.
