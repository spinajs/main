---
"@spinajs/orm": patch
---

The write capture compares a model builder's table name exactly as written when it decides whether the builder writes its model's table. A builder sends the name given to `into()`, `in()` or `from()` as one identifier, so `Invoice.update(...).in('archive.invoice')` writes a table named `archive.invoice`, and on PostgreSQL `in('INVOICE')` writes `"INVOICE"`, not `"invoice"`. The capture used to take both for a write of `invoice`: it read and locked rows of `invoice`, handed them to the observers, and confined the statement to their keys. Any spelling other than the model's table name now counts as a write of another table, so with `db.WriteCapture.Required` listing `invoice` it is refused before it is sent (the list is still matched without case or schema). The trade-off: on a database that takes `INVOICE` for `invoice`, a write through that spelling of a table the list does not name is not handed to the observers.
