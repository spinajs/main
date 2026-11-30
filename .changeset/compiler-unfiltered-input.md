---
"@spinajs/compiler": patch
---

`@UnfilteredInput(reason)` of `@spinajs/authz-http` is recorded: the access ref of the route's entry point in `authz.entryPoints` carries `unfilteredInput`, the route's own reason or else its class's, beside `allowAnonymous` and `resource`.
