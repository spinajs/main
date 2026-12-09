---
"@spinajs/orm": minor
"@spinajs/tenancy-orm": minor
---

New `BuilderContext.scopedBy`: the column in which each row of a statement's table records the scope it was written in. Inside a tenant scope, `@spinajs/tenancy-orm` confines a select, update or delete marked with it to `<column> = <tenant id>`, also with no tenant model registered and when the select is embedded in another statement; any other marked statement throws `NotSupported`, and a statement also marked `unconfined` is still refused.
