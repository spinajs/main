---
"@spinajs/threading": major
---

`sleep` is no longer exported: import it from `@spinajs/util`, where it also accepts a time span. `criticalSection` queues through `KeyedMutex` of `@spinajs/util`; same ordering and error behaviour.
