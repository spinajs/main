---
'@spinajs/email-verification': patch
---

The manifest holds every setting of `emailVerification`, so `spinajs generate:config-types` gives types to the time limits, cache sizes and cache times too: `emailVerification.timeoutMs`, `lru.*`, `lists.refreshSeconds`, `dns.*`, `rdap.*`, `orm.cleanupIntervalMs` and `ttlSeconds` of an HTTP provider. They were left out. Names, bounds and defaults did not change.
