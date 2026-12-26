---
"@spinajs/fs": patch
---

`readStream()` of a directory on `fsNative` rejects with `IOFail`; it returned a stream that failed later before. `zip('/')` works on a provider without a `basePath` and archives the working directory.
