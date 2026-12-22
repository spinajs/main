---
"@spinajs/scheduler": major
---

`defined` is no longer exported: import `omitUndefined` from `@spinajs/util`. The package uses the shared `isCrash`, `isPlainObject`, `omitUndefined`, `numberOrNull` and `BoundedMap` helpers instead of local copies. A `crash` getter that throws now reads as "not a crash" instead of throwing.
