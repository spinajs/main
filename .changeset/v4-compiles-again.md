---
"@spinajs/orm": patch
"@spinajs/session-provider-db": patch
---

Restores three fixes that merges into `v4` had dropped. None of them was released without the fix.

- `@spinajs/orm` write capture reads the index list of an upsert in the database of the model's connection again.
- `@spinajs/orm` write capture reads the rows after a write with a locking read inside a transaction again.
- `@spinajs/session-provider-db` treats a session as expired again when its `Expiration`, or a column a revocation selects by, cannot be read.
