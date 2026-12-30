---
"@spinajs/http-socket": major
---

A `SocketPrincipalSource` registered in a child container adds to those of its parents. Before, it hid them: a client with a valid credential of a parent's source, such as a bearer token, connected as unattended, or was refused with `http.socket.auth.required`.

Check in your application:

- **Who can sign in may change.** A source registered as a factory or with `@NewInstance()` was never asked; it signs clients in now. Remove one you do not want.
- A server in a child container now also accepts the credentials of the parents' sources. A parent's source with a lower or equal `order` runs before the child's: it decides who the client is, and when it refuses the credential the child's source is not asked. Give the child's source a lower `order` to keep it first.
- To keep a parent's source out of a child, register a class of the same name there whose `authenticate()` answers `null`.
- Two sources of one `name` stop the start of the server with `is registered twice`. Before, the server started and refused every handshake. Register a replacement once, either `as(TheSource)`, or as a `SocketPrincipalSource` after `DI.unregister(TheSource)`: registered both ways it is now in the list twice.
- A source bound only with `asValue` is no longer read. Register a class or a factory.

The parents' sources reach a server that belongs to the child: create the child with `isolateSingletons: true`. A plain `DI.child()` does not resolve a server of its own; it answers the server of the root, which asks the root's sources only.
