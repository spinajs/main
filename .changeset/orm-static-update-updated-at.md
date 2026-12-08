---
"@spinajs/orm": major
---

The static `Model.update(data)` of a model with `@UpdatedAt()` sets that column to now (UTC) in every row it matches, as an instance `update()` and an upsert already do; it used to leave the update time as it was. A value for the column in `data` is kept. `Model.update({})` is still refused with `sets no column` rather than turned into a write of the stamp alone.
