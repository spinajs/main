---
"@spinajs/compliance": patch
---

Uses the shared helpers of `@spinajs/util` and `@spinajs/exceptions` instead of local copies; the evidence digests and section order are unchanged. An error message of a thrown non-Error object now reads `[object Object]` instead of its `toString`.
