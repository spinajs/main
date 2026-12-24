---
"@spinajs/cache-orm": patch
---

The bulk-write capture reads `db.WriteCapture.MaxRows` and `db.WriteCapture.Required` as the ORM configuration schema declares them instead of checking their types itself.
