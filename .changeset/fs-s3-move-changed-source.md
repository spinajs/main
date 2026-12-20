---
"@spinajs/fs-s3": patch
---

`move()` and `rename()` delete the source only if it still has the ETag read before the copy (`DeleteObject` with `If-Match`). A source written by someone else during the copy is kept and the call rejects with an `IOFail`; before, the newer version was deleted.
