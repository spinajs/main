---
'@spinajs/authz-orm': patch
---

The select guard reads the `sync()` mark from `query.Context.relationSync`. A merge brought back its import of `relationSyncOf` from `@spinajs/orm`, which no longer exports it, so the package did not compile. No behaviour change: the read a relation list's `sync()` makes of its existing rows is still not guarded.
