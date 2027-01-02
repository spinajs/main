---
"@spinajs/authz-ir": patch
---

The OpenFGA export keeps `setsWithin` of a relation, and `readOpenFga` reads it back, so an export of a policy with `setsWithin` restores the same policy hash. `irToRebacConfig` lists such a relation in `problems`.
