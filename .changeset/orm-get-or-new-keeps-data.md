---
"@spinajs/orm": patch
---

`Model.getOrNew(data)` no longer deletes an auto-increment key from the `data` object it is given; only the new model is built without it.
