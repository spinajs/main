---
"@spinajs/authz-orm": patch
---

The runtime guard and the access list middleware read the mark of a relation list's `sync()` statements from `query.Context.relationSync`; `relationSyncOf()` is gone from `@spinajs/orm`. No behaviour change.
