---
"@spinajs/durable": minor
"@spinajs/scheduler": patch
"@spinajs/workflow": minor
---

`@spinajs/durable` exports `normalizeRetry(options, defaults, where)`, which checks a retry policy and fills in what the caller left out. The scheduler and the workflow engine use it; their defaults stay as they were.

What to do:

- `normalizeRetry` moved from `@spinajs/workflow` to `@spinajs/durable`. Code on a 4.0 pre-release that imported it takes it from there and passes its own defaults as the second argument.
- A workflow refuses a `backoff` other than `'fixed'` and `'exponential'`, which counted as `'exponential'` until now. In the options of `@Workflow` it stops the start of the registry with an `InvalidArgument`. In the options of a step the step is rejected with it, also when an unfinished instance replays a step that already succeeded: the instance fails, and its finished steps are compensated. An instance that ended as `compensated` cannot be retried. When the value is on a compensable step itself, its compensation is refused too: the instance ends with the reason `compensation-failed` and the step is not undone until you correct the value and call `retry()`.
- Before you deploy, look through the `retry` options of your steps, above all where they are plain JavaScript, typed as `any` or built from data; the compiler finds the others. The policy is not stored with an instance, so the tables cannot be searched for it.
