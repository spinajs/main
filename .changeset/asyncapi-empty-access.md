---
"@spinajs/asyncapi": patch
---

A socket command whose `@SocketAccess` permissions the build could not read (`access: []` in the manifest) gets `x-authz-permission: []` on its `send` operation, as OpenAPI does for such a route. It had no access extension, like a command without a rule.
