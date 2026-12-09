---
"@spinajs/orm": patch
---

Instance `destroy()` of a `@SoftDelete()` model sets the deleted-at property to the instant written to the row, so the instance no longer reads "not deleted"; a refused `destroy()` leaves it as it was.
