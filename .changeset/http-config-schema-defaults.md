---
"@spinajs/http": patch
---

Every `http.*` key the package reads is now typed and defaulted by the configuration schema, so a bad value fails the boot with `InvalidConfiguration`; `http.throttle.rules[].limit` accepts 0, and `DEFAULT_STATIC_ORDER` and `DEFAULT_STATIC_ROUTE` are removed.
