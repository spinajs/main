---
"@spinajs/orm": patch
---

`@Model()` throws `OrmException` when another model class of the same name on another table is registered already, naming both tables. Before, the second class was silently left out of the Orm's models and failed with `Not implemented` at its first query. The same name on the same table (one module loaded twice) is let through as before.
