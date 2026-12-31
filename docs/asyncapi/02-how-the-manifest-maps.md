# How the manifest maps to the document

The generator documents what `spinajs build` recorded in `app.manifest.json`. These tables show what the recorded facts become in the AsyncAPI document.

## Channels and operations

The document has no annotations of its own. Channels, messages and extensions come from the [socket controllers, queue messages and workflows](../manifest/01-manifest-format.md#socket-controllers-and-contracts) of the manifest, and payload schemas from its `schemas`. Channels are named after the transport:

| Source | Channel | Operations |
| --- | --- | --- |
| Socket command | `socket/<prefix>/<command>` | `<prefix>.<command>.send` (payload) and `<prefix>.<command>.receive` (reply) |
| Socket event | `socket/<prefix>/events/<event>` | `<prefix>.events.<event>.receive` |
| Request of the contract a controller is bound to | `socket/<prefix>/requests/<name>` | `<prefix>.requests.<name>.receive` (payload) and `<prefix>.requests.<name>.send` (reply) |
| Queue message | `queue/<className>` | `queue.<className>.send` |
| Workflow signal | `workflow/<name>/<signal>` | `workflow.<name>.<signal>.send` |

`send` and `receive` of commands and requests are seen from the client: the server [asks a client](../http-socket/07-rooms-and-push.md#ask-a-client-and-wait), so the client receives a request and sends the reply. `<name>` of a request is the full name from the contract.

A command channel and a request channel carry a `request` and a `reply` message; an event channel an `event` message; a queue channel a `message`; a workflow channel a `signal`. Message names are `<prefix>.<command>.request`, `<prefix>.<command>.reply`, `<prefix>.requests.<name>.request`, `<prefix>.requests.<name>.reply`, `<prefix>.events.<event>`, the class name and `workflow.<name>.<signal>`. Each points at a schema under `components.schemas`; a type without a derived schema, a signal included, gets an empty payload.

Queue routing keys come from configuration at runtime, so a queue channel carries `x-spinajs-routing: queue.routing.<className>` pointing at the key that holds the real one, and `x-spinajs-kind` with the message kind (`job` or `event`).

## Extensions

| Manifest | Extension |
| --- | --- |
| Command marked `stream` | `x-spinajs-stream: true` on its `receive` operation, and `x-spinajs-stream-frames: ['chunk', 'end', 'fail']`. The reply message is one item |
| Command option `idempotent`, `ordered`, `timeoutMs` | `x-idempotent`, `x-ordered`, `x-timeout-ms` on the `send` operation |
| Command `@SocketAccess` permissions, else the controller's | `x-authz-permission` on the `send` operation |
| Command whose `@SocketAccess` rule (its own, else the controller's) filters fields | The reply message gets an inline copy of the result schema: every property optional and marked `x-spina-fields: '<permission>'`, the rule's first permission. `''` when the build could not read the permission (a call or an unread spread); the reply is still marked, because the server filters it |
| Workflow signal | `x-spinajs-workflow` (the workflow name) on the channel, and `x-spinajs-permission` when the newest version that waits for the signal declares one (within one version, an entry with a permission wins). All versions share the channel; a computed signal name (`'*'`) and a name with `#` or `*` get none. The `signal` message has an empty payload schema. In the address, the message name and the operation key, every character of a workflow or signal name other than a letter, a digit, `_`, `:` and `-` is written as `$<hex code point>;` (`a/b` is `a$2f;b`), so `a/b` + `c` and `a` + `b/c` stay two channels |

Payload schemas are copied into `components.schemas` without `$id`, `$schema` and `x-*` keys. A component is named after its type. When two types have the same name, for example from two packages, the first one the document reaches keeps it and the next one is named after its whole schema id (`spinajs/billing/Message` becomes `billing_Message`), as in the OpenAPI document.

A command whose `@SocketAccess` permissions the build could not read (a call or an unread spread, `access: []` in the manifest) gets `x-authz-permission: []`: the guard still runs, so the operation is not shown as unguarded. The command's own `@SocketAccess` is written, else its controller's: the rule that decides the call. When both are declared, http-socket requires both, and only the command's is shown.

## Errors

The reply message of a command is its result type. With `errorSchemaId` set to the `$id` of a schema in the manifest, an `error` message is added to every command and request channel, next to the reply. An id the manifest does not have adds nothing, and gives no error. The CLI does not set it: call `manifestToAsyncApi` from code to describe the error reply.

There is no tag or `@Public` mapping in AsyncAPI output: socket authorization appears only as `x-authz-permission`.

## Known limits

- Only the commands and events of socket controllers, the requests of their contracts, queue messages and workflow signals are described. Left out: messages the server pushes to rooms or connections, a contract no controller is bound to, a payload schema given to `@Payload(schema)` or `@Command(name, { schema })`, socket policies and middleware, and HTTP routes, which belong to the OpenAPI document.
- The reply of a stream command is described as one item; the frames are named by the extension, not modelled as messages.

## Related

- [Describe socket messages through TypeScript types](recipes/02-describe-messages-through-types.md): a controller and the document it gives.
- [Generate a document](01-generate-a-document.md): the command, the function and their options.
- [Manifest format](../manifest/01-manifest-format.md#socket-controllers-and-contracts): the entries on the left side of the tables.
