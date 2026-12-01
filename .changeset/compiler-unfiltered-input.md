---
"@spinajs/compiler": patch
---

`@UnfilteredInput(reason)` of `@spinajs/authz-http` is recorded: the access ref of the route's entry point in `authz.entryPoints` carries `unfilteredInput`, the route's own reason (also one a subclass inherits for a handler it overrides) or else its class's, beside `allowAnonymous` and `resource`.
