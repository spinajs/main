---
"@spinajs/fs-onedrive": patch
---

`metadata()`, `append()`, and `copy()` or `move()` to another provider no longer reject when only the temp file of the finished work cannot be deleted. A `cleanup` on `fs-temp` removes it later.
