---
"@spinajs/configuration-db-source": patch
---

From the 3.x merge-up (#918). Breaking: the watch poll reads the Watch column of each row, not the slugs declared watched in code; an unreadable value fails only its own row.

`exposeOptions.watch` only seeds the `Watch` column when a row is inserted; an administrator turns polling of a row on or off by writing the column. The watch timer runs once the table is ready, whether or not anything is watched, and each tick reads the table raw and converts every watched, exposed row on its own, so a `Value` its `Type` cannot read is refused for that row and the other rows still apply. A refused row is tried again once its `Value` or `Type` changes.
