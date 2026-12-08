---
"@spinajs/orm": minor
---

An insert writes a `@BelongsTo` foreign key the caller set to `null` as NULL when nothing is attached to the relation, as it writes a plain column and as the static insert of a plain object already did. It used to leave the column out, so its default applied, and a bulk insert mixing a model and a plain object with that `null` threw. A `NOT NULL` key given `null` is now refused with `InvalidArgument`. A key the caller did not set (`undefined`, or the `null` the constructor filled in from the column default) is still left out. See the upgrade guide.
