---
"@spinajs/queue-http-progress": patch
---

The job status route decides in one place which jobs send `error`: `dead`, `error` and `retrying`. The replies are the same as before.
