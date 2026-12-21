---
"@spinajs/fs-s3": patch
---

`readStream(path, encoding)` emits `error` on the returned stream when the body breaks off; before, the error was uncaught. Destroying the returned stream closes the body.
