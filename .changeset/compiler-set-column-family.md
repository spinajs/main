---
"@spinajs/compiler": patch
---

A `@Set()` column is recorded with the SQL family `text` (it was `json`): the converter stores its members joined by a comma. `spinajs migrate-diff` compares such a column as text. With `db.Models.Source = 'manifest'`, the model's JSON schema of such a column is `{ type: 'string' }` (was `{ type: 'object' }`), as with the database as the source: the comma-joined string `toJSON()` writes.
