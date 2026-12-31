---
"@spinajs/tenancy": patch
"@spinajs/tenancy-http": patch
---

`tenancy-http` reads `tenancy.http.*` with the defaults the `tenancy` schema fills at boot, and `@spinajs/tenancy` no longer exports `TENANCY_DEFAULTS`: read the keys from `Configuration` instead.
