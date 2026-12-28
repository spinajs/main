---
"@spinajs/http": patch
"@spinajs/client": patch
---

A `boolean` route argument reads `1` sent as text as `true`, and answers 400 for any value that is not `true`, `false`, `1` or `0`, such as the `on` of a checkbox without a `value` or a name sent twice (`?b=false&b=true`); before, all of these arrived as `false`. The generated zod schemas follow the same rule.
