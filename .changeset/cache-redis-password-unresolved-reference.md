---
"@spinajs/cache-redis": patch
---

A password that cannot be loaded is refused in `cache.redis.password`. When the value is still a reference such as `aws-secrets://prod/redis#password`, because no imported package registers its protocol, the boot stops with an `InvalidConfiguration` that names the key. A value that itself begins like `name://` is refused too.
