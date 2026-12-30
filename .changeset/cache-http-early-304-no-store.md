---
"@spinajs/cache-http": patch
---

The 304 that `@ResponseCache({ store: 'validator' })` sends before the action carries the `Cache-Control` the route set on its reply. Before, a signed-in caller got `no-store` on it, which `@spinajs/authn-http` sets before the route runs and the route replaces only on its own reply; it told the client to drop the reply it had just been told is current. The value is kept with the `ETag`; an entry stored before the upgrade has none and behaves as before until its `ttl` ends.
