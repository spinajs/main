---
"@spinajs/orm-history": patch
---

The history markers (`$invalidDate`, `$nonFinite`, `$bytes`, a bigint as text) also apply inside an array or a plain object. PostgreSQL hands a `timestamp[]` holding `infinity` over as an array of non-finite numbers, and a `point` as `{ x, y }`; the history wrote `null` for such a member, and an update between `[Infinity]` and `[-Infinity]` was not recorded. A value without such a member, such as a parsed JSON column, is kept as it is.
