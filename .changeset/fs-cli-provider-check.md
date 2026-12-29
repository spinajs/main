---
"@spinajs/fs": patch
---

`fs-info`, `fs-zip` and `fs-unzip` find their file system with `provider()`, as the functions of `@spinajs/fs` do, instead of a check of their own. An unknown name fails as before.
