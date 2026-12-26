---
"@spinajs/fs-s3": patch
---

`read()` takes the object from S3 straight into memory. Before, it went through a file in `fs-temp-s3`, which stayed there when it could not be read back. A subclass that changes the content for `read()` overrides `doReadStream()` or `doRead()` now, not `doDownload()`.
