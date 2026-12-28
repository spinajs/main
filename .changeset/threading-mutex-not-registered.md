---
"@spinajs/threading": patch
---

A `mutex_*` function without a registered backend fails with `Type Mutex is not registered at container` instead of `DI.resolve(...).acquire is not a function`.
