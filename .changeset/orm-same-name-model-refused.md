---
"@spinajs/orm": major
---

`@Model()` throws `OrmException` when another model class of the same name on another table is registered already, naming both tables. Before, the second class was silently left out of the Orm's models and failed with `Not implemented` at its first query; an application whose second model was never queried booted. Rename one of the classes. The same name on the same table (one module loaded twice) is let through as before.
