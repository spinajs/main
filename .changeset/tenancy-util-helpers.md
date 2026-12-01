---
'@spinajs/tenancy': patch
---

Tenancy uses `@spinajs/util`'s `isPlainObject`, `UNSAFE_KEYS`, `isPathPrefix` and `BoundedMap` in place of its local copies; behaviour is unchanged.
