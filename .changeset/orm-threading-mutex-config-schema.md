---
"@spinajs/orm-threading": patch
---

`threading.mutex.holder`, `checkInterval` and `ttl` now have a configuration schema with their defaults (`''`, 500, 0), so a `checkInterval` below 1 ms or a negative `ttl` fails the boot with `InvalidConfiguration`.
