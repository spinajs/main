---
"@spinajs/orm-sql": patch
---

An insert or update without a model converts `false` as it converts `true`: with the converter registered for `Boolean`. Before, `false` was bound as it is, so a converter of your own, for example one that stores `Y` and `N`, wrote `Y` for `true` and `false` for `false`. With the shipped converter `false` is bound as `0`, as `true` is bound as `1`: a boolean column stores the same as before, a PostgreSQL integer column takes `false` instead of refusing it, and a PostgreSQL text or JSON column without a converter of its own stores `0` where it stored `false`. Give a JSON column `@Json()`, or pass the JSON text, to keep the boolean.
