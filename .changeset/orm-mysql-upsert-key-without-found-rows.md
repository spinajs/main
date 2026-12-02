---
"@spinajs/orm-mysql": patch
---

On a MySQL connection that turns mysql2's `FOUND_ROWS` client flag off (`Options: { flags: '-FOUND_ROWS' }`), an upsert of a model with a single `AUTO_INCREMENT` key whose conflict changed no value now gives the model the key of the row it hit. The server reports that key through `` `Id` = LAST_INSERT_ID(`Id`) `` with 0 affected rows, and `insertedKeys()` dropped it because it took 0 as "nothing written". An insert id of 0 still reports no key, so an upsert without that clause behaves as before.

Patch: a model instance that stayed keyless now gets its key; nothing that worked behaves differently.
