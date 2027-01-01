---
"@spinajs/privacy": patch
---

The `privacy` schema now holds the defaults of `privacy.audit.keep` (`[]`), `privacy.audit.reads` (`false`), `privacy.retention.batch` (`500`) and `privacy.erase.chunk` (`500`), and the package config ships them; the readers no longer carry their own fallbacks.
