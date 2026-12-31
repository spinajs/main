---
"@spinajs/durable": patch
---

`DurableSystemClock.setTimeout()` waits at most 2^31 - 1 ms (about 24.8 days) for a longer time, instead of firing at once. A workflow or a schedule with a `timeout` such as `'30d'` now runs and is no longer ended as timed out right after its start.
