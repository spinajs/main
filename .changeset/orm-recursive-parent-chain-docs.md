---
"@spinajs/orm": patch
---

Docs: the `@Recursive()` tsdoc no longer says a populate "loads all to the top". It marks a `@HasMany` relation, whose populate loads every descendant level; any other relation kind stays refused at populate. The relations guide gains "Load the parent chain of a node": `Model.query().where('Id', node.parent_id).withRecursive('Id', 'parent_id')` walks from a node up to the root. No behaviour change.
