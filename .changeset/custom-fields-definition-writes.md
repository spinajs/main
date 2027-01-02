---
"@spinajs/custom-fields": minor
---

`CustomFieldDefinitions` writes definitions: `define()` adds a field, `change()` changes or renames it, `remove()` deletes it. Stored values follow in the same transaction: a rename moves them to the new key, a removal deletes them, and a type change is refused while there are values the new type cannot read, unless it is called with `{ force: true }`, which deletes them.
