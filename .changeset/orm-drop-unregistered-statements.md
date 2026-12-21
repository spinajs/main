---
'@spinajs/orm': major
---

`RecursiveQueryCompiler`, `GroupByQueryCompiler` and `JunctionModelPropertyHydrator` are removed: nothing registered or resolved them. To change a recursive query or `GROUP BY`, extend the dialect's select compiler, override `recursive()` or `group()`, and register it as `SelectQueryCompiler`.
