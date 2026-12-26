---
"@spinajs/log-common": patch
---

`BatchQueue`: a flush that the timer starts and that fails, or takes longer than `exportTimeoutMs`, is no longer an unhandled rejection. With `@spinajs/log` that ended the process.
