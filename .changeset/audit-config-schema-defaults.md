---
"@spinajs/audit": patch
---

`audit.confirmTimeoutMs`, `audit.deferred.*` and `audit.hashKey.secret` take their defaults from the schema and the shipped config file, and a trail's `retry.delay` that is negative or not a duration like `"2s"` now fails the boot instead of the first write.
