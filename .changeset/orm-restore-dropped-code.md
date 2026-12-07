---
'@spinajs/orm': patch
---

`@spinajs/orm` compiles again. Two merge resolutions on `v4` kept one side of a conflict whole and dropped the other: the merge of `v4` into #1830 lost the imports of `ORM_CONNECTION`, `quoterOf`, `refuseTargetWithoutKey`, `rowHooks`, `withRowHooks`, `RowHooks` and `modelDriver` in `model.ts` and the static insert's helpers `_rowsOf()`, `_markInstanceInsert()`, `_beforeStaticInsert()` and `_afterStaticInsert()`; the merge of `v4` into #1676 lost the imports of `ModelBulkOperation`, `refuseWhereOfEmptyGroups()` and `refuseSubSelectsOfEmptyGroups()` in the delete and update builders, and the `IQueryMiddleware` signature of the middleware sort. They are restored as #1561, #1613, #1671, #1706, #1565, #1851, #1854, #1855 and #1856 wrote them; no behaviour changes beyond what those pull requests shipped.
