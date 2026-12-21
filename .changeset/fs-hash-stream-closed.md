---
"@spinajs/fs": patch
---

`FileHasher.hashStream()` rejects with an `IOFail` when the stream closes before its end or was already read. Before, it never settled.
