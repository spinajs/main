---
"@spinajs/fs-ftp": patch
---

A `read()`, `copy()`, `move()`, `hash()` or `metadata()` whose work is done no longer rejects when only its temp file cannot be deleted. Before, a finished `move()` to another provider was reported as failed. A `cleanup` on `fs-temp` removes the file later.
