---
"@spinajs/http": patch
---

A `boolean` route argument reads `1` sent as text as `true`, and answers 400 for text that is not `true`, `false`, `1` or `0`; before, all of these arrived as `false`.
