---
'@spinajs/compiler': patch
---

`ENGINE_STEPS` and `EngineStep` are not exported from `@spinajs/compiler` any more, and an engine step has no `owners`. The field named the packages that were to take the
step over as a compiler plugin; none does, and only a planning script of this repository read it, which is deleted too.
