---
"@spinajs/http-socket": patch
---

A `SocketConnectionContext` registered in a child container adds to those of its parents. Before, it hid them: a connection lost the keys the parents set, such as its tenant from `@spinajs/tenancy-http/socket`, and connection state recovery did not ask them. A context registered as a factory or with `@NewInstance()` is asked too; it was left out before.

This holds for a `SocketServer` that belongs to the child: one created with `isolateSingletons: true`, or one that registers `SocketServer` itself. A plain `DI.child()` does not resolve a server of its own; it answers the server of the root, which asks the root's contexts only.

Check two things in your application:

- Register a context as a class or a factory. One bound only with `asValue('SocketConnectionContext')` is no longer read.
- Register a replacement of a context once, either `as(TheContext)` or as a `SocketConnectionContext` after `DI.unregister(TheContext)`. Registered both ways it is now asked twice, and a handshake in which it sets a key is refused with `both set the key`.

To replace a parent's context in a child container on purpose, register a class of the same name in the child.
