---
'@spinajs/authn-token': major
---

`TokenValidator` holds `validate` and its cache. `DbTokenService` injects it and `validate` of the service calls it.

A subclass of `DbTokenService` no longer has `Status`, `CacheConfig` and `cache`. An override of `DbTokenService.validate` works as before.
