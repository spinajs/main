---
"@spinajs/log-common": patch
---

A `@Logger` property resolves its logger again on the first read after `Log.clearLoggers()`, so a class keeps logging through the new logger configuration instead of the disposed logger and its old targets.
