---
"@spinajs/fs": patch
---

`zip()` of a local provider stores the content of a directory given as `[path, entryName]` under that name. The archive got an empty folder instead.
