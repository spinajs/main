---
"@spinajs/orm": minor
---

A write that reached no row no longer makes the instance read clean: after `update()`, `archive()`, a soft `destroy()` or `save()` whose UPDATE the driver counted as 0 rows, the changes still count as changes, the new `@UpdatedAt` stamp of `update()` and `save()` stays on the instance and counts as one too, `archive()` puts the archived-at column back, the deleted-at column keeps its value, and `save()` does not count the row in `Updated`. A driver result without a row count re-baselines and counts as before.
