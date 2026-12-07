---
'@spinajs/di': patch
---

A list resolved for a context reuses the instances of the cached list. `Array.ofType(T).for(context)` takes each matching singleton that the cached `Array.ofType(T)` collection already holds instead of resolving it again, so a contextual resolve over cached singletons costs about as much as the plain list. The result is unchanged: the same instances in the same order, conditions still run once per registration, and `@NewInstance()`, factory, `@PerInstanceCheck()` elements and anything not cached yet are resolved as before.
