---
"@spinajs/orm": minor
---

`whereAny(...branches)`, `whereAll(...branches)` and `whereNone(...branches)`, with their `orWhereAny` / `orWhereAll` / `orWhereNone` forms, add one bracket of branches joined by `OR`, `AND` or `NOT ( ... OR ... )`. A branch is anything `where()` takes alone but a `Lazy`: an object, a callback group, `true` / `false`, `RawQuery`. `orWhereNot()` is the `OR` form of `whereNot()`. `WhereBranch<T>` types a branch. A branch on an aggregate column is refused with `InvalidArgument`, as any aggregate condition inside a group.
