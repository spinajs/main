---
"@spinajs/replay-orm": patch
---

Uses `compareStrings` from `@spinajs/util` and `errorMessage` from `@spinajs/exceptions` instead of local copies; the replay CLI prints `[object Object]` instead of the object's own text for a thrown non-Error object.
