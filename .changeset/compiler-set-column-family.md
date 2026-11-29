---
"@spinajs/compiler": patch
---

A `@Set()` column is recorded with the SQL family `text` (it was `json`): the converter stores its members joined by a comma. `spinajs migrate-diff` compares such a column as text.
