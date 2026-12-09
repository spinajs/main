---
"@spinajs/orm": minor
---

The write capture names a primary key that has no key text of its own (a `@Uuid()` key's 16 bytes) by its model value through the column's converter, the dashed uuid, when that text converts back to exactly the same value, and binds it back through the converter. Observers now get such rows in `rows` with that `id` instead of counting them in `keylessRows`, and an upsert that supplies such a key is read by it instead of reaching them with `unknownKeys: true`. Keys that have text of their own keep it unchanged.
