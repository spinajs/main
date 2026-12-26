---
"@spinajs/orm": minor
---

`alterTable()` has `set()` and `uuid()` like `createTable()`. The type of `smalltext()` is gone from both: no such column type exists, and calling it always threw. Use `text()`.
