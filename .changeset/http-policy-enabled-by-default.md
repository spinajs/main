---
"@spinajs/http": minor
"@spinajs/authn-http": patch
---

`BasePolicy.isEnabled()` returns `true` unless a policy overrides it, as `RouteMiddleware.isEnabled()` does. A policy that always takes part writes `execute()` alone; policies that implement `isEnabled()` work as before.
