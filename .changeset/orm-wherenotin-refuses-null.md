---
'@spinajs/orm': major
---

`whereNotIn(column, list)` and `where(column, 'not in', list)` throw `InvalidArgument` when the list holds `null` or `undefined`. `NOT IN (..., NULL)` matches no row in SQL, so such a list turned an exclusion into an empty result, and a delete or update narrowed by it into a silent no-op. Filter the missing values out first; for rows whose column is NULL, group the exclusion with `orWhere(column, null)` (`where(function () { this.whereNotIn(column, list).orWhere(column, null); })`), since an ungrouped `orWhere` would widen the rest of the query. `whereIn()` is unchanged.
