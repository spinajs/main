---
"@spinajs/orm": patch
---

`save()`, `sync()` and `dehydrate()` call the helpers that stand next to them instead of repeating them. Nothing changes for an application.
