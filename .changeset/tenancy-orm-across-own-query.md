---
"@spinajs/tenancy-orm": patch
---

`.acrossTenants(reason)` inside the callback of a to-one or many-to-many `populate()` or of a join now throws `InvalidOperation`. That query is folded into another statement and never runs, so the escape was silently not applied. Call `.acrossTenants()` on the query that runs; inside a one-to-many `populate()` callback it still widens the relation's own statement.
