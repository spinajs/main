---
"@spinajs/asyncapi": patch
---

A socket command without its own `@SocketAccess` gets its controller's permissions as `x-authz-permission`, as OpenAPI does for a route under a controller `@Access`. It was shown without an access extension, like an unguarded command.
