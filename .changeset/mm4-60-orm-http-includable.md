---
"@spinajs/orm-http": minor
---

From the 3.x merge-up (#784): `@Includable` marks the relations a request may load, `@Include(Model)` checks the request value named like the argument against them (400 for any other name or for more than 16), `@FromModel` honours the same list once a model marks a relation, and `readInclude` and `Model.includableRelations()` are exported.
