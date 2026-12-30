---
"@spinajs/cache-http": patch
---

A `bigint` among the options of `@ResponseCache` is refused with `InvalidArgument` instead of a `TypeError`. The default of `cache.http.timeout` is in the configuration schema only: `RESPONSE_CACHE_DEFAULT_TIMEOUT_MS` is gone, and `new ResponseReads(…)` takes the time limit as a required argument.
