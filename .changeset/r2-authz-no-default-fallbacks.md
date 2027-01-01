---
"@spinajs/authz": patch
---

The host, `DefaultAuthzAdmin` and the scope attribute schemas take the defaults of `authz.*` from the configuration schema only. `readDomainConfig()` no longer merges over `AUTHZ_DEFAULTS`: called directly, it needs the `authz` section of a booted `Configuration`.
