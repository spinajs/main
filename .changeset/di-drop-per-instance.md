---
"@spinajs/di": major
"@spinajs/compiler": patch
"@spinajs/manifest": patch
---

`@PerInstance()`, `ResolveType.PerInstance` and the lifetime `per-instance` are removed. Migration: write `@Singleton()`, which does exactly the same. A class compiled against 3.x that carries `@PerInstance()` is still resolved as a singleton.
