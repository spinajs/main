---
"@spinajs/orm": patch
---

`save()` of an owner knows what `sync()` or `update()` of its loaded list has written. A many-to-many link added that way was inserted a second time by the next `save()`, and a row or a link added that way and then removed from the list stayed in the database. Two effects for code that calls `save()` after `sync()` or `update()` of the same list: a row that `sync(callback)` kept is no longer deleted, and when your own transaction rolled back after the `sync()` or `update()`, the write is not repeated. Load the models again, or call `sync()` again.
