---
"@spinajs/orm-sqlite": patch
---

A join added inside a belongs-to populate callback is aliased `$Order_UowClient$` on SQLite instead of `$Order.UowClient$`, so its columns can be read from the select list (it failed with `no such column: $Order.UowClient$.Name`). Other dialects and joins that are not nested are unchanged.
