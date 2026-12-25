---
"@spinajs/cli": patch
---

`spinajs generate:config-types` refuses a manifest of another version or with an invalid shape, as the other generators do. Before, it wrote declarations from whatever the file held.
