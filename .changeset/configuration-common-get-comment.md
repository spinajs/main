---
"@spinajs/configuration-common": patch
---

Corrects the description of `Configuration.get()`: without a default it returns `undefined` for a missing path, not `null`.
