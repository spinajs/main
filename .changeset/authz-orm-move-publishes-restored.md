---
"@spinajs/authz-orm": patch
---

A model or bulk update, `reparent()` and an upsert through the model that move `@AccessResource` rows under another `@Parent` publish the authz change again. Two merges had dropped the publish, so decisions cached through the old parent lasted until `authz.cache.ttlSeconds`; only an upsert whose keys the capture could not read still published.
