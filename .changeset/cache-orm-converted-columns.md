---
"@spinajs/cache-orm": patch
"@spinajs/orm": minor
---

`@spinajs/cache-orm`: an insert into a model with a `@Uuid()` key or `partitionBy` column drops only the cached rows and lists it changed. The stored bytes have no tag text, so every insert dropped every cached entry of the table. A bulk write with `cache.orm.bulkWrites: 'capture'` names its rows and partitions on such a table too.

A cached list by a `partitionBy` column with a converter of your own (a status stored as `1`, read as `'open'`) now shows an inserted row. The list is tagged with the model's value and the insert was tagged with the stored one, so the list missed the row until its TTL. An insert drops every entry of the table when the model's value has no tag text: a boolean, a date or time, a set, a JSON object.

Read such a column through the model and write the value in a `where()` as the model holds it. An insert no longer drops a list read by the stored value (`where('Status', 1)` in place of `'open'`, a select without a model, another model of the table without the converter); it lives until its TTL.

**Upgrade with a shared store:** an insert does not drop entries the older version stored for such a stored value. They live for at most `cache.maxTtl` (1 hour by default).

`@spinajs/orm` exports `hydratedValue(descriptor, column, row)`: the value of a column in a raw row as the model holds it.
