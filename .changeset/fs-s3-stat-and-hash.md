---
"@spinajs/fs-s3": major
---

`stat()`, `hash()`, `metadata()` and `getMetadata()` of a missing object throw `IOFail` with its path and the AWS error in `inner`, as the other file systems do; before, the message was only `UnknownError`. `hash()` with another algorithm than SHA-256 reads the object and still throws `NoSuchKey`; any other AWS error is passed on as before. `hash()` without an algorithm uses `fs.hasher.defaultAlgorithm` instead of always SHA-256.

**Migration:** code that catches the AWS error `NotFound` of these methods catches `IOFail` instead. When you set `fs.hasher.defaultAlgorithm` to something else than `sha256`, call `hash(path, 'sha256')` to keep the old value; it is also the only one read from the metadata, any other reads the whole object.
