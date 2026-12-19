---
"@spinajs/configuration-db-source": patch
---

From the 3.x merge-up (#909): a shared row the schema refuses is skipped with an error naming it, instead of failing the boot. `ConfiguratioDbSource` checks the shared rows in `Id` order and logs `configuration row <Slug> refused: <violation>` on the `configuration-db-source` channel; the configuration keeps the value from the earlier sources or the schema default.
