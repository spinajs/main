---
'@spinajs/orm': patch
---

The keyset paging loop of `SelectQueryBuilder` and the table loop of the schema diff's `introspectSchema()` carry a `spinajs-orm-ignore ORM102` comment with the reason, above the loop where the analyzer reads it. No behaviour change: the manifest fragment of the package builds without its two ORM102 warnings.
