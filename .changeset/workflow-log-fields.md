---
"@spinajs/workflow": minor
---

The log lines of the engine, the worker, the workflow service and the lifecycle listeners carry their data as fields (`instanceId`, `workflow`, `version`, `event`, `listener`, `signal`, `key`, `error`), not only in the text, so a log can be filtered by them. In the text, a value with a space or an unusual character is quoted now: `workflow instance "order 7": lease renewal failed`. A thrown value that is not an `Error` is logged under `error` like any other, and the line "the lease was lost before the activation was recorded" carries its error.
