---
"@spinajs/authz": patch
"@spinajs/authz-cache": patch
"@spinajs/authz-queue": patch
---

An `async` listener of the `ChangeBus` of `@spinajs/authz`, also of the one that `@spinajs/authz-cache` or `@spinajs/authz-queue` registers, that fails is logged like any other failing listener. It was an unhandled rejection, which ends the Node process by default.
