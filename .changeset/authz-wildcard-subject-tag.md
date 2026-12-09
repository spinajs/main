---
"@spinajs/authz": patch
---

A cached decision, and a kept access plan, now also carry the tag `subject:<type>:*` of the principal, each companion and its `onBehalfOf` chain. A grant revoked from, or a deny assigned to, a wildcard subject such as `user:*` publishes only that tag; before, no cached entry carried it, so the change reached the principals of that type only when their entries expired (`authz.cache.ttlSeconds`, 60 s by default). Principals of other types keep their entries.
