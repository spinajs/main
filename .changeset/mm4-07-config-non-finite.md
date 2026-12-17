---
"@spinajs/configuration": patch
---

From the 3.x merge-up (#917): Breaking: a value in a configuration module that has a schema and is or coerces to a non-finite number (`'1e999'`, `'Infinity'`, a literal `Infinity` or `NaN`) now fails the boot with `InvalidConfiguration`, and `set()` of one is refused.
