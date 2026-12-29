---
"@spinajs/authz-cache": patch
---

`TagBusChangeBus` uses the `CacheService` of the container that built it. In an application in a child container it used the one of the root container, so permission changes went to another tag bus. In such an application pass its container to `cache(name, container)` for values tagged with decision tags: `cache()` alone uses the root container, which these changes no longer reach.
