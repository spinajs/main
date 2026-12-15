---
"@spinajs/orm": patch
---

The write capture compares the schema when it decides whether a model builder writes its model's table. `Invoice.update(...).in('archive.invoice')` used to count as a write of `invoice`: the capture read and locked rows of `invoice`, handed them to the observers and confined the statement on `archive.invoice` to their keys. It now counts as a write of another table, so with `db.WriteCapture.Required` listing `invoice` it is refused before it is sent. A model builder pointed at its own table under a schema the model's table name does not carry (`in('public.invoice')` for a model of `invoice`) is judged the same way.
