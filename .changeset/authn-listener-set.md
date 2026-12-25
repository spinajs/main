---
"@spinajs/authn": patch
"@spinajs/authn-cache": patch
"@spinajs/authz": patch
"@spinajs/authz-cache": patch
"@spinajs/authz-queue": patch
---

An `async` listener of the credential change bus (`@spinajs/authn`, `@spinajs/authn-cache`) that fails is logged like any other failing listener. It was an unhandled rejection, which ends the Node process by default.
