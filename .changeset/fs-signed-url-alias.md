---
"@spinajs/fs": major
---

`fs.getSignedUrl()` is removed from every file provider. Migration: `files.getSignedUrl(path, until)` becomes `files.signedUrl(path, { until })`, and `files.getSignedUrl(path)` becomes `files.signedUrl(path)`. A provider class of your own that still defines `getSignedUrl()` is no longer refused when it is created, and no middleware checks that method: move its code to the `doSignedUrl(path, opts)` hook.
