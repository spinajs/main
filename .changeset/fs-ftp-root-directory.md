---
"@spinajs/fs-ftp": patch
---

`dirExists('/')` and `isDir('/')` answer `true`, and `hasEntries('/')` tells whether the root holds anything. `isDir()` answers `false` and `stat()` answers `null` when the parent folder is missing, instead of failing with `550`.
