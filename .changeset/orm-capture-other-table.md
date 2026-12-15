---
"@spinajs/orm": patch
---

The write capture no longer takes a model builder pointed at another table with `into()`, `in()` or `from()`. It used to read and lock rows of the model's own table, hand those rows to the observers, and confine the statement on the other table to their keys, so the statement changed none or the wrong rows of that table. Such a write is now sent as compiled and handed to no observer; with `db.WriteCapture.Required` listing its table it is still refused. A builder of a listed model pointed at a table the list does not name is no longer refused.
