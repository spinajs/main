---
"@spinajs/orm": patch
---

The mark of a statement a select took over from another builder (`mergeBuilder()`, `mergeStatements()`, `mergeStatementsAsGroup()`) is now the statement's own `MergedInto` property, naming that select, instead of a `WeakSet` held by the builder. `isMerged()` answers as before.
