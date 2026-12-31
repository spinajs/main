---
"@spinajs/workflow": minor
---

Every line logged during an activation carries the `instanceId`, `workflow` and `version` of its own instance: `ctx.log`, the log of a compensation, the engine and any service a step calls. The fields come from `LogContext`. Wrap a listener or callback that something outside the activation calls in `LogContext.bind()`. `ctx.log` writes to the logger `WORKFLOW`, no longer to `WORKFLOW.WORKFLOW`.

An activation has a request store now, also without `@spinajs/tenancy`. `@spinajs/authz` keeps its data there: within one activation a decision is reused until its time runs out, and loaded attributes and ancestors until the activation ends.

`@spinajs/log` is a dependency; `@spinajs/queue`, which this package needs, already has it.
