---
"@spinajs/authz-orm": patch
---

Classes of one resource type on one table that declare different `@Parent` columns, or one column as different types, are refused with `AuthzConfigError` naming two of them: a write through any class of the table, `authz:ancestors-rebuild`, `authz:ancestors-verify` and `authz:compile` throw. Before, the rebuild read such a table by the first registered declaring class, so a parent only another class declared was linked by that class's writes and dropped by the next rebuild, and the compiled policy hash depended on registration order. Declare the same `@Parent` columns on every class of the type that maps to the table.
