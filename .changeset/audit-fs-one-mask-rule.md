---
"@spinajs/audit-fs": patch
---

The check whether a trail hides `data.path` asks `maskReaches()` of `@spinajs/audit` instead of a copy of its rule. Stored events and subjects do not change.
