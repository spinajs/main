---
"@spinajs/util": patch
"@spinajs/cache": patch
"@spinajs/cache-orm": patch
"@spinajs/cache-redis": patch
"@spinajs/tenancy": patch
---

An `async` listener of the tenant change bus or of a cache tag bus that fails is logged like any other failing listener. It was an unhandled rejection, which ends the Node process by default. `ListenerSet` of `@spinajs/util` passes the value to `onError(err, value)` too.
