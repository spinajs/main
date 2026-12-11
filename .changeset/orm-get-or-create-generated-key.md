---
"@spinajs/orm": patch
---

`getOrCreate(pk, data)` matches a primary key column through `pk` when one is given and skips it when `data` does not carry it. PostgreSQL and MySQL report the primary key as `Unique`, so `getOrCreate(null, data)` without the generated key in `data` no longer throws `InvalidArgument: value cannot be undefined`. Without `pk`, a key that `data` carries (`getOrCreate(null, { Code: 'PL' })`) is still matched, and a missing value of a non-key `Unique` column still rejects with `InvalidArgument`.
