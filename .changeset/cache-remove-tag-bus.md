---
"@spinajs/cache": minor
"@spinajs/cache-orm": minor
"@spinajs/cache-redis": minor
---

Invalidations travel over `@spinajs/message-bus` only; the table `cache_tag_log` is read once per poll.
