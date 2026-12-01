---
'@spinajs/configuration': patch
---

A read inside a configuration branch looks up its own path in values split once per root instead of walking and comparing every value of that root, so its cost no longer grows with the values it does not touch; no read answers differently.
