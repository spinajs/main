---
"@spinajs/manifest": minor
"@spinajs/compiler": minor
---

Socket entries record three more decorators of `@spinajs/http-socket`: a `@SocketPolicyGroup([...])` group is in `policies` with each member's own options (so doctor `AUTHZ003` no longer reports a handler guarded only by one), `@Payload(schema)` gives `payloadSchema`, the `$id` of the schema the runtime validates, and `@UseSocketMiddleware(Type, ...options)` gives `middlewares` on the controller and on a command. `inheritSocketHandlers` merges a base's class middlewares before the subclass's own.
