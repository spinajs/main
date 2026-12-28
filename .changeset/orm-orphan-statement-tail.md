---
"@spinajs/orm": patch
---

`sync()` of a has-many relation builds the orphan delete and the soft-delete stamp in one place. The SQL is the same.
