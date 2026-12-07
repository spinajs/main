---
'@spinajs/di': patch
---

A list resolved for a context reuses the instances of the cached list. `Array.ofType(T).for(context)` takes each matching singleton that the cached `Array.ofType(T)` collection already holds instead of resolving it again, so a contextual resolve over cached singletons costs a small multiple of the plain list (2-3.5x measured, down from about 10x). The result is unchanged: the same instances in the same order, conditions still run once per registration, and `@NewInstance()`, factory, `@PerInstanceCheck()` elements and anything not cached yet are resolved as before. Because a cached singleton's injections are no longer collected again, such a resolve no longer throws when an injected property's type has become unresolvable since the instance was built, the same as the plain list.
