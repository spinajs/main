---
"@spinajs/cache-orm": patch
"@spinajs/orm": minor
---

`@spinajs/cache-orm`: a write to a model whose `partitionBy` or key column has a converter now drops the cached lists and rows it changed. A cached list is tagged with the model's value (`Status=open`), but an insert, and a bulk write with `cache.orm.bulkWrites: 'capture'`, dropped the tag of the stored value (`Status=1`), so the list missed the change until its TTL. A `@Uuid()` key or partition column stored as bytes is now named too, where an insert used to drop every entry of the table.

A list that a select built without a model reads by such a column, or a second model of the table without the same converter, is now dropped by every write to the table. An insert also drops every entry of the table when the model's value has no tag text: a boolean, a date or time, a set, a JSON object.

Write the value in a `where()` as the model holds it. An insert does not drop a list read through the model by the stored value (`where('Status', 1)` in place of `'open'`); the list lives until its TTL.

**Upgrade with a shared store:** an insert does not name entries that the older version stored for such a stored value or for a select without a model, also while old and new processes run side by side. They live for at most `cache.maxTtl` (1 hour by default). Clear the shared store after the upgrade to avoid it.

`@spinajs/orm` exports `hydratedValue(descriptor, column, row)`: the value of a column in a raw row as the model holds it.
