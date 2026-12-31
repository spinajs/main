---
"@spinajs/authz-rebac": patch
---

The schema fills `authz.rebac.limit` (`maxDepth` 8, `maxCalls` 10000) when it is unset, and the package config ships `authz.rebac.caveats: {}` with the other defaults.
