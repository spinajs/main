---
'@spinajs/orm': major
---

`whereNotIn(column, list)` and `where(column, 'not in', list)` throw `InvalidArgument` when the list holds `null` or `undefined`. `NOT IN (..., NULL)` matches no row in SQL, so such a list turned an exclusion into an empty result, and a delete or update narrowed by it into a silent no-op. Filter the missing values out first, or add `orWhere(column, null)` for rows whose column is NULL. `whereIn()` is unchanged.
