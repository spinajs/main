---
"@spinajs/compiler": minor
---

`spinajs doctor` gains the `CACHE` rules. `CACHE001` (warning) reports a route's own `CacheControl` on a route it never runs on (not GET, HEAD or FILE) or on a route that returns nothing or a Node stream. `CACHE004` (warning) reports `CacheControl` with `public: true` on a route with `@Access` or `@Policy` that names no `vary`, where a shared cache could hand one user's reply to another.
