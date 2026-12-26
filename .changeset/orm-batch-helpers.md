---
"@spinajs/orm": major
---

`insertChunked`, `deleteChunked`, `whereInGroups`, `purgeBatch`, `bumpVersionRow`, `IN_CHUNK` and the types `DeleteChunkedOptions` and `PurgeBatchOptions` are removed: the query builder does the same.

Migration:

- `insertChunked(driver, table, rows)` becomes `rowsAffected(await driver.insert().into(table).values(rows))`, which splits the rows by the driver's limits. An empty array throws `InvalidArgument`, where the helper returned `0`. Several statements now run in one transaction, so when one fails no rows stay. `rowsPerStatement` has no replacement.
- `deleteChunked(driver, table, column, values, { where })` becomes a loop over `chunk(values, 1000)` of `@spinajs/util` with `driver.del().from(table).whereIn(column, part).where(where)`; write the `1000` for `IN_CHUNK` too.
- `whereInGroups(query, groupColumn, column, groups)` becomes `query.whereAny(...branches)` with one branch per map entry: `function (this: IWhereBuilder<unknown>) { this.where(groupColumn, group).whereIn(column, values); }`.
- `purgeBatch(driver, { table, key, where, limit })` becomes a select of the keys with `.where(where).orderBy(key).take(limit)` and, when it finds rows, `driver.del().from(table).whereIn(key, keys).where(where)`. The default `limit` was 500.
- `bumpVersionRow(driver, table, key, column)` becomes `driver.insert().into(table).values({ ...key, [column]: 0 }).orIgnore()` and then `driver.update().in(table).increment(column).where(key)`.
