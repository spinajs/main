---
"@spinajs/authn-token": patch
"@spinajs/orm-sql": patch
---

A `@Set()` column reads an empty set as `[]` and `NULL` as `null`; they came back as `['']` and `[null]`, and saving the latter replaced `NULL` with an empty set.
