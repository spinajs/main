---
"@spinajs/http": patch
---

A tenant's own `@RateLimit({ config })` limit now applies when the app's value of that limit is `false`; before, `false` took the limit off the route for every tenant.
