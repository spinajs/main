---
"@spinajs/fs": patch
---

`fsNative` without `basePath` reads its root, the working directory: `list('/')` and `stat('/')` rejected, `exists('/')`, `dirExists('/')` and `hasEntries('/')` were `false`. The shipped temp cleanup strategies refuse to sweep a backend whose root is the working directory; each sweep logs a warning.
