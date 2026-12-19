---
"@spinajs/audit-workflow": patch
---

A failed step's `workflow.step.finished` event records `data.error = { name, step? }` and no longer the error message: a message can quote the data the step worked on, and these events carry no data subject that erasure could find them by. The full error stays in the `__workflow_step` row.
