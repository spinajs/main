---
"@spinajs/orm": patch
---

A has-many, many-to-many or recursive populate no longer drops children whose key hydrates as another type than the owner's (a `TEXT` foreign-key column against an `INTEGER` key, an `@Int64` key read as a string). The relation middlewares compared keys with `===` and as `Map` keys; numbers and bigints are now compared by their text form.
