---
"@spinajs/cache-http": patch
---

A burst of requests for one key runs the action of a `@ResponseCache` route once per process, also when the store answers the lookups of the burst together, as a Redis client can. Before, each of these requests ran the action.
