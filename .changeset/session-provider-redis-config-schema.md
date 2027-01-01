---
"@spinajs/session-provider-redis": patch
---

`authn.session.redis` has a schema: `host`, `port` (1 to 65535), `path`, `username`, `password`, `db` (at least 0), `keyPrefix` and `tls` are type-checked at boot, other ioredis options pass through, and an unset section is `{}`.
