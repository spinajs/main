---
"@spinajs/cache-http": patch
---

`cache.http.timeout` and `cache.http.waitTimeout` take their defaults (250, 5000) from the schema only, and the package ships `lib/config/cache-http.js` with the same values.
