---
"@spinajs/validation": patch
---

`DataValidator` no longer falls back to empty options: its configuration schema, loaded with it, always yields the `validation` section.
