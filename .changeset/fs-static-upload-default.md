---
"@spinajs/fs": patch
---

Static `fs.upload(srcPath)` without a destination uploads to `fs.defaultProvider` under the name of the source file. It threw a `TypeError`.
