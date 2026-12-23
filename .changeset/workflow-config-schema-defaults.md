---
"@spinajs/workflow": patch
---

The `workflow` section is defaulted and validated by its schema only: an invalid `workflow.retry` or `workflow.compensationTimeout` now fails the boot with `InvalidConfiguration` instead of `InvalidArgument` when the engine resolves, and `WORKFLOW_DEFAULTS` is removed (read the defaults from the schema or `src/config/workflow.ts`).
