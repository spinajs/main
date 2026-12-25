---
"@spinajs/queue": patch
---

A job that fails with a value that cannot be turned into text is recorded as failed and its `onFailed()` runs; its row no longer stays `executing`.
