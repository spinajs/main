---
"@spinajs/authz-orm": minor
---

`@AccessResource(type, { partial: true })` and `registerAccessResource(model, type, { partial: true })` declare a table that places only some resources of a type under a parent and is not their register. A resource of such a type exists without a row and then has no parent; a child that names it keeps the link, in a write and in `authz:ancestors-rebuild`. Inserting its row puts it and everything below it under the row's parents and drops the decisions cached at it; deleting the row takes them out again and forgets no grant. `typesAbove(type, { required: true })` lists no type above a partial one. An id that no key column can hold, that the database matches to a row of another spelling, or whose row the read cannot see stays unknown. The option is refused on a model with `@SoftDelete()` or `@Archived()`. A type is partial only when every class registered for it sets the option; types that do not use it behave as before.
