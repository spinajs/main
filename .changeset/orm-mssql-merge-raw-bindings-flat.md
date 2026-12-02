---
"@spinajs/orm-mssql": patch
---

An MSSQL upsert whose update list holds `RawQuery` entries (`onDuplicate(...).update([RawQuery.create('[Name] = ?', ['x'])])`) works. The `MERGE` compiler put each raw entry's bindings into the statement's bindings as one nested array, and a raw entry without bindings as an empty one, so the driver refused the statement ("Validation failed for parameter 'p1'. Invalid string."). The bindings are now flat, in statement order, as on the other dialects. An update list of column names compiles as before.
