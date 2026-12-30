---
"@spinajs/workflow": minor
---

The BIGINT columns of the workflow models use `@Int64('number')`, so `WorkflowEventModel.Id` is a number on every driver. An instant the engine computes from a fraction of a millisecond (`ctx.sleep(1.5)`, a wait `timeout` or a retry `delay` given as a number) is stored as the next whole millisecond. A sleep, a wait or workflow `timeout` and a retry `delay` or `maxDelay` are at most 8.64e15 ms (100 million days): a longer one is refused with `InvalidArgument`. `ctx.sleepUntil()` refuses a number beyond `Number.MAX_SAFE_INTEGER`.
