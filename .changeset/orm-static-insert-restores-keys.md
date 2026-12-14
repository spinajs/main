---
"@spinajs/orm": patch
---

`Model.insert()` refused for a row without its `assigned` key no longer leaves the rows before it with the `uuid` keys and `@Version` values it gave them: every row keeps what it had.
