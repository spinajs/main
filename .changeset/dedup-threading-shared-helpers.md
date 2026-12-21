---
"@spinajs/threading": patch
---

`criticalSection` queues through `KeyedMutex` of `@spinajs/util` and `sleep` is re-exported from it (it now also accepts a time span, not only milliseconds); same ordering and error behaviour.
