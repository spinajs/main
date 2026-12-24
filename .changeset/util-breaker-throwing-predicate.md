---
"@spinajs/util": patch
---

A circuit breaker whose `ShouldHandle` throws during the trial call lets the next call be the trial; it rejected every later call before.
