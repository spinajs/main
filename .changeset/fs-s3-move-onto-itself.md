---
"@spinajs/fs-s3": patch
---

`copy()` and `move()` reject with an `IOFail` when the destination is the source object: the same key with the provider itself or another provider on the same bucket as `dstFs`, the same object behind a wrapper, or the same key without `dstFs`. Before, such a `move()` deleted the only copy.
