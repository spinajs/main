---
"@spinajs/compiler": patch
---

The manifest no longer shows a route as open to anonymous callers for `@Access('doc:read', { allowAnonymous: true })`. `@Access` has no such option: the guard refuses those callers. Use `@AllowAnonymous()`, which is recorded as before.
