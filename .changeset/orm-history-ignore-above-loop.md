---
'@spinajs/orm-history': patch
---

The paging loop of `currentWhere` carries its `spinajs-orm-ignore ORM102` comment above the loop, where the analyzer reads it. No behaviour change: the manifest fragment of the package builds without the ORM102 error again.
