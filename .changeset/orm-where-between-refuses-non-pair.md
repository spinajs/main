---
"@spinajs/orm": major
---

`whereBetween()` and `whereNotBetween()` refuse a value that is not a pair with `InvalidArgument` (`whereBetween() takes an array of exactly two values, none of them null, undefined, NaN or a RawQuery; for a raw range use where(column, 'between', RawQuery.create('? AND ?', [from, to]))`), as `where(column, 'between', ...)` already did. Before, they compiled `BETWEEN ? AND ?` whatever the value: `undefined`, `null` or `[]` bound nothing, `[1]` one value, `[1, null]` / `[1, NaN]` a NULL bound, and a `RawQuery` was dropped. The query returned no rows, `whereNotBetween()` with half a pair returned the rows below the bound, and three values failed at the server. A pair of numbers, strings, bigints or `DateTime`s compiles exactly as before. Breaking: a call that ran now throws; pass a pair, or a raw range through `where(column, 'between', RawQuery)`.
