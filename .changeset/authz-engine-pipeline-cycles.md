---
"@spinajs/authz": patch
---

Internal: a nested check reaches the check pipeline through the engine (`engine.pipeline`), and the relation lookup moves to engine/context/relation.ts, so pipeline/index.ts, pipeline/delegate.ts, the pipeline steps, context/host.ts and context/request.ts no longer import each other in a cycle. No behaviour change.
