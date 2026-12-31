---
"@spinajs/log": patch
---

Uses `escapeRegExp` from `@spinajs/util` for the archive file-name prefix; it also escapes `/`, which is harmless in the RegExp built from it.
