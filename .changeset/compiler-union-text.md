---
"@spinajs/compiler": patch
---

A nullable list of functions in a text column, `(() => string)[] | null`, counts as a list in the SQL checks, like any other nullable list.
