---
"@spinajs/fs-s3": patch
---

`upload()` takes the file info fields it stores from the list `metadata()` reads them back with. The stored metadata is the same.
