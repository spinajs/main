---
"@spinajs/di": patch
---

A service still resolving when its container is disposed or its cache cleared is disposed when it finishes and its `resolve()` rejects with `ResolveException`; it was cached in the disposed container and never disposed before. A service that finishes while the others are being disposed is disposed with them.
