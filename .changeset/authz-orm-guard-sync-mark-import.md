---
'@spinajs/authz-orm': patch
---

The package compiles again after two merges broke it. The select guard reads the `sync()` mark from `query.Context.relationSync`: a merge had brought back its import of `relationSyncOf` from `@spinajs/orm`, which no longer exports it. `RECURSIVE_QUERY`, the message of the refusal of access marks on a `withRecursive()` select, is defined in `marker.ts` again and imported by the list middleware and the builder extension: a merge had removed it while both still used it. No behaviour change.
