---
"@spinajs/fs": patch
---

`fsNative.zip()` rejects with the exception the destination provider throws, as `copy()` and `move()` do. It wrapped every one but `IOFail` in an `IOFail`, so a refusal such as a `CodedHttpException` reached an HTTP client as a server error.
