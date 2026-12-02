---
"@spinajs/orm": major
"@spinajs/orm-sql": major
---

`whereBetween()` and `whereNotBetween()` convert each bound as `where(column, 'between', ...)` does: through the column's declared converter, else by the value's class (`Date`, `DateTime`, `boolean`, `TimeSpan`), with or without a model. Before, the bounds were bound as given: on an INTEGER `@DateTime` column a `DateTime` pair matched no row, and on a text column, an undecorated column or a builder without a model the statement held the objects, which the driver converted to the same UTC text when it bound them (same rows). Binding changes with the same rows: a `DateTime` pair binds ISO UTC text, a boolean pair `0` / `1`; a `@Json` pair binds its JSON text (it failed at the server). Numbers, strings and bigints bind as before; the alias rule is unchanged. `BetweenStatement` takes the container and the model as an optional fifth constructor argument (additive), which `SqlBetweenStatement` carries through `clone()`.
