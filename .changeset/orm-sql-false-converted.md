---
"@spinajs/orm-sql": patch
---

An insert or update without a model converts `false` as it converts `true`: with the converter registered for `Boolean`. Before, `false` was bound as it is, so a converter of your own, for example one that stores `Y` and `N`, wrote `Y` for `true` and `false` for `false`. With the shipped converter the stored rows are the same: it binds `0`.
