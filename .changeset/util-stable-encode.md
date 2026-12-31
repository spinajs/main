---
"@spinajs/util": minor
---

New function `stableEncode(value)`: a text for a cache key or a hash that is the same for equal values, whatever the order of object keys, map entries and set items, and different for values of different types. `1`, `1n`, `'1'` and `new Date(1)` give four texts. `stableStringify` stays the one to use for JSON; it throws on a `bigint` and writes a `Date` like its ISO string.
