---
"@spinajs/cache": patch
---

Nothing changes for an application. The stale window is cut to `cache.maxTtl` in one place, where the entry is written, and the internal list of failed operations no longer names `publish`: the message bus counts a message that is not sent, as `messageBus.publishFailed`.
