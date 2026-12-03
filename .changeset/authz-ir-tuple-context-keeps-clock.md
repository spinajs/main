---
"@spinajs/authz-ir": patch
---

A conditional tuple's caveat context can no longer fix `env.now` in the reference evaluator, as #1062 made it and as `RebacCaveats` in `@spinajs/authz-rebac` does: the clock is the evaluation instant. A merge on the way of the replay work dropped that rule, so a stored `env.now` decided a time-bound caveat (`env.now < env.until` held for a tuple dated 2020). `ExplainNode.tupleContext`, and so the replay's caveat audit, no longer names `env.now` as a path the tuple supplied. A context key that is not a parameter path (`env` alone, or a path with an empty segment) is ignored, as in the engine: before, `{ env: { now, until } }` replaced the whole env and moved the clock that way.
