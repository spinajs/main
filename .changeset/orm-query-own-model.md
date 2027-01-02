---
"@spinajs/orm": major
---

A query for a class without its own `@Model()` is refused: `createQuery(Sub, ...)`, `insert()`, `insertOrUpdate()`, `update()`, `archive()`, `save()`, `fresh()` and `refresh()` of a `Sub` instance, and a many-to-many relation with `Sub` as its junction model throw `OrmException` (`model Sub has no @Model() of its own; give it its own @Model(), or query the model it extends`) and write nothing. It concerns a class that extends a model and carries a property decorator such as `@Ignore()`, but no `@Model()`. Add `@Model('<table>')` and `@Connection()` to the class, or query the model it extends. The static methods of such a class and `destroy()` of its instances still run as the model it extends, and `createQuery(Sub, builder, false)` is not affected.
