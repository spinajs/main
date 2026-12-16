---
"@spinajs/privacy": patch
---

`erase()` refuses with `PrivacyConfigError`, before any write, when a connection it writes on has a transaction of the caller open: inside it, the erasure's own transaction is only a savepoint, so the report and the `erased` listeners would claim writes the caller may still roll back. A dry run stays allowed.
