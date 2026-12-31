---
"@spinajs/http": patch
---

`@RateLimit({ config: false })` no longer fails the registration of its route with `@RateLimit is missing default` when `validation.coerceTypes` is on, as it is in the shipped configuration.
