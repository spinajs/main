---
"@spinajs/audit-workflow": patch
"@spinajs/workflow": minor
---

`workflow.instance.finished` records `data.reason` only when the engine wrote it. The text a caller gave `WorkflowService.cancel(id, reason)` is recorded as `cancelled`: it is free text, and the trail may be sealed and kept for years with no data subject to erase it by. `@spinajs/workflow` exports `WORKFLOW_ENGINE_REASONS`, the reasons its engine writes itself.
