---
"@spinajs/authz-orm": minor
---

`@spinajs/authz-orm`: after filtering, the list middleware writes `query.Context.principalReads.authz` (the plan's key, its rendered tags, its TTL and the filter's statements), or why it cannot; `restrict()` returns the statements it added.
