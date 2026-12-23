---
"@spinajs/email-verification-redis": patch
---

`RedisEmailVerificationStore` passes `emailVerification.redis` to ioredis as the schema fills it (`keyPrefix` `ev:` by default) instead of adding its own `keyPrefix` fallback.
