---
"@spinajs/configuration": patch
---

`configuration.isDevelopment`, `isProduction` and `isLocal` are derived from the environment name that `load()` chose, without a second chain of fallbacks. Their values do not change.
