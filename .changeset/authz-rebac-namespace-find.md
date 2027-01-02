---
"@spinajs/authz-rebac": minor
---

`NamespaceSchema.find(type, name, test)` answers the first relation or permission that `type#name` reaches and for which `test` holds, and `caveatsReachable()` uses it. The hash of a schema and the answers of `caveatsReachable()` stay the same.

**Breaking** for code written against an earlier build of `@spinajs/authz-rebac`: `reachFind(schema, type, name, test)` is gone. Call `schema.find(type, name, test)`.
