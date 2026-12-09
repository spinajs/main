---
"@spinajs/scheduler": patch
---

`@spinajs/scheduler` compiles again under `@types/node` 18. `@types/node` 18 declares `AsyncLocalStorage.snapshot()` as an intersection type, and the scheduler's tick wrapper inferred its result type from it as `unknown`. The wrapper now takes its result type from the tick function alone. Nothing changes at runtime.
