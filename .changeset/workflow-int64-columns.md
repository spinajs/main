---
"@spinajs/workflow": minor
---

The BIGINT columns of the workflow models use `@Int64('number')`, so `WorkflowEventModel.Id` is a number on every driver. An instant the engine computes from a fraction of a millisecond (`ctx.sleep(1.5)`, a wait or workflow `timeout` given as a number) is stored as the next whole millisecond. A retry `delay` must be whole milliseconds: a fraction of one is not supported.
