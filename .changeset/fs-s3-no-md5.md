---
"@spinajs/fs-s3": major
---

`write()` and `upload()` store no `md5` metadata any more: nothing in the framework read it, and each upload read the file a second time for it. Objects stored before keep theirs.

**Migration:** code that reads `md5` from `metadata()` or `getMetadata()` compares `hash`, the SHA-256 of the content, or calls `hash(path, 'md5')`, which reads the object.
