---
"@spinajs/configuration": patch
---

`system.dirs.schemas` has to be a list of non-empty paths. Text instead of a list passed the check and then failed in `@spinajs/validation` with a `TypeError`; now the boot fails with `InvalidConfiguration`.
