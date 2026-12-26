---
"@spinajs/configuration-common": major
---

`format()` passes `undefined`, not `null`, to a variable or a function when the placeholder has no option, as the type `Value(option?: string)` says. A default parameter now works. Migration: in your own `ConfigVariable` classes and in functions you pass to `format()`, replace `option === null` with `option === undefined`.
