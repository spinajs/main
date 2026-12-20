---
"@spinajs/fs-s3": patch
---

`move()` and `rename()` delete the source only if it still has the ETag read before the copy (`DeleteObject` with `If-Match`). A source written by someone else during the copy is kept and the call rejects with an `IOFail`; before, the newer version was deleted. Reading the ETag costs one extra `HeadObject` request per move. The new provider option `conditionalDelete` (default `true`) set to `false` restores the unconditional delete, without the extra request, for a store that refuses `If-Match` on `DeleteObject`. A missing source still rejects with the SDK's `NoSuchKey` error of the copy.
