---
"@spinajs/fs-s3": patch
---

`append()` and `copy()` or `move()` to another provider no longer reject when only the temp file of the finished work cannot be deleted. The cleanup of `fs-temp-s3` removes it later.
