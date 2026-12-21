---
"@spinajs/validation": patch
---

Uses the shared `isThenable`, `isPlainObject` and JSON-pointer escape helpers of `@spinajs/util` instead of local copies; the exported `isThenable` keeps its name and behaviour.
