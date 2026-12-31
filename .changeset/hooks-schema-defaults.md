---
"@spinajs/hooks": patch
---

`hooks.timeoutMs` and `hooks.maxDepth` now get their defaults only from the hooks schema, which the new `HooksConfigBootstrapper` registers again after `DI.clearCache()`.
