---
"@spinajs/fs": major
---

`fs.getSignedUrl()` is removed from every file provider. Migration: `files.getSignedUrl(path, until)` becomes `files.signedUrl(path, { until })`, and `files.getSignedUrl(path)` becomes `files.signedUrl(path)`.
