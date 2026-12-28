---
"@spinajs/orm": patch
---

`remove()` of a belongs-to relation with a nullable foreign key clears the owner's key before it deletes the related row, so it no longer fails on a foreign key constraint. With a nullable key and `ON DELETE CASCADE` the owner's row now stays, with a NULL key.
