---
"@spinajs/fs-ftp": patch
---

A `download()` that fails (missing folder or file, broken transfer) leaves no temp file in `fs-temp`.
