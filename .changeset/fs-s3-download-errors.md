---
"@spinajs/fs-s3": patch
---

`download()`, and `read()`, `copy()`, `append()`, `zip()` and `unzip()` on top of it, reject with an `IOFail` when the body breaks off. Before, the error was uncaught and the call never settled. A failed download leaves no temp file.
