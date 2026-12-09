---
"@spinajs/configuration-db-source": patch
---

The watch timer of exposed options with `watch: true` no longer keeps the process alive: a script or worker that ends without `DI.dispose()` exits instead of polling forever.
