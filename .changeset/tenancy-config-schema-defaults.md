---
"@spinajs/tenancy": patch
"@spinajs/tenancy-orm": patch
---

The `tenancy` schema and the shipped `tenancy` config file now hold the defaults of `tenancy.*` (`registry`, `registryCacheMs`, `config.overridable`, `tenants`, `http.*`), and a closed-root or reserved-segment path in `tenancy.config.overridable` fails the boot with `InvalidConfiguration` instead of `InvalidOption`.
