---
"@spinajs/orm": patch
---

The mark of a statement a select took over from another builder (`mergeBuilder()`, `mergeStatements()`, `mergeStatementsAsGroup()`) is now the statement's own `MergedInto` property, naming that select, instead of a `WeakSet` held by the builder. `isMerged()` answers as before for the select that merged the statement; a select whose merged statements another select took over in turn no longer reports them.
