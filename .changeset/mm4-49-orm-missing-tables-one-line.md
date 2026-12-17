---
"@spinajs/orm": patch
---

From the 3.x merge-up (#937): the `Orm` of a migration tool (`resolveMigrationTool()`) logs one warning that lists every missing model table instead of one warning per model; an application boot keeps its per-model warnings.
