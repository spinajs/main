---
"@spinajs/compiler": patch
---

The compiler walks base classes, the classes of a file and inherited routes and socket handlers through one helper each. A class's chain follows only its `extends` clause; a class without one has no base. The bases of an interface merged into a class are never walked: before, a class without an `extends` clause took the first base of such an interface (`interface Plain extends Base {}` beside `class Plain {}`) as its own, so a model could take an access resource or a tenant and a controller an `@UnfilteredInput` reason it does not have at run time. No framework package and no compiler test fixture declares such a class, so no fragment changes; the quoted option keys the build now reads are the change of `compiler-one-helper-per-job`.
