---
"@spinajs/authn-http": patch
"@spinajs/authn-oidc": patch
"@spinajs/authn-token": patch
"@spinajs/authz-http": patch
"@spinajs/orm": patch
"@spinajs/users": patch
"@spinajs/users-http": patch
---

Log lines that carry only the class of an error take it from `errorClassOf()` of `@spinajs/exceptions`. A subclass of `Error` that sets no `name` is logged by its class name in every package, before as `Error` in some; an error with a `name` of its own is logged by that name; and a thrown `null` is logged as `null`, not `object`. The `planError` of a slow query record and the message of `authn:token-create` use it too.
