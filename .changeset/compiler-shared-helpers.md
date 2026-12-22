---
"@spinajs/compiler": patch
---

Uses the shared helpers of `@spinajs/util` and `@spinajs/exceptions` instead of local copies; no behaviour change. A plugin that throws a value that is not an `Error` is reported in its diagnostic with `[object Object]` where the text of its `toString` was used before.
