---
'@spinajs/orm': patch
---

`SingleRelation.populate()` with an owner whose foreign key is `null` or `undefined` sends no statement. A nullable key column populates the relation: `Value` is `null` for a `null` key and stays `undefined` for an `undefined` key, so a later `save()` does not write it as a detach; a key column that is not nullable throws `InvalidOperation`. Before, an `undefined` key (an unsaved owner, or a select that left the column out) queried the target with no condition, and `first()` / `firstOrFail()` loaded the target table's first row as the related model; a `null` key sent an `IS NULL` query that found nothing.
