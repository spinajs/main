---
"@spinajs/authn-keys": patch
---

`authn.keys` is checked by the configuration schema only: `cache.ttlSeconds` above 300 now fails the boot instead of being lowered to 300 with a warning, `KeysConfig.cache` is required, and `DEFAULT_KEY_CACHE` is removed.
