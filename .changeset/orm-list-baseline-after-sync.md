---
"@spinajs/orm": patch
---

`save()` of an owner knows what `sync()` or `update()` of its loaded list has written. A many-to-many link added that way was inserted a second time by the next `save()`, and a row or a link added that way and then removed from the list stayed in the database.
