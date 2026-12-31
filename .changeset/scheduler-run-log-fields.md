---
"@spinajs/scheduler": patch
---

Every line written with `ctx.log` carries the `runId`, `schedule` and `attempt` of its own run; until now all of them carried those of the first run in the process. The logger of `ctx.log` is `SCHEDULER`, as documented, and no longer `SCHEDULER.SCHEDULER`: a logging rule with that name needs the new one.
