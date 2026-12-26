---
"@spinajs/orm": patch
---

A query extension is written as a class that extends `SelectQueryExtension`, `InsertQueryExtension`, `UpdateQueryExtension` or `DeleteQueryExtension`. The second way, `defineQueryExtension()` with the types `QueryExtensionDefinition` and `QueryTarget`, is removed before its first release.
