---
'@spinajs/authn-token': major
---

`TokenValidator` holds `validate` and its cache. `DbTokenService` injects it and `validate` of the service calls it.

A subclass of `DbTokenService` no longer has `Status`, `CacheConfig` and `cache`. An override of `DbTokenService.validate` works as before.

`Owners`, `Profiles` and `Generator` are properties of both classes now. A subclass of `DbTokenService` that sets one of them itself no longer changes what `validate` asks: register the class in DI, as the docs describe.
