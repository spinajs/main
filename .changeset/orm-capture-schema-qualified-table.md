---
"@spinajs/orm": patch
---

The write capture compares the whole name when it decides whether a model builder writes its model's table. A builder sends the name given to `into()`, `in()` or `from()` as one identifier, so `Invoice.update(...).in('archive.invoice')` writes a table named `archive.invoice`. The capture used to take it for a write of `invoice`: it read and locked rows of `invoice`, handed them to the observers, and confined the statement to their keys. It now counts as a write of another table, so with `db.WriteCapture.Required` listing `invoice` it is refused before it is sent. Case is still ignored.
