---
"@spinajs/configuration": patch
---

`manifestOf()` and `manifestSettingsOf()` use the container's own search through its parents. The nearest container still wins.
