---
"@spinajs/orm": minor
"@spinajs/authz-orm": patch
---

The member `principalScopes` of a query builder's `Context` names the packages whose filter on the statement depends on who is asking, so that a query cache never serves its rows to another principal. It follows `clone()`, stream pages and the populate selects of the relation query it was set on, and a statement that executes takes over the marks of the selects it embeds. `@spinajs/authz-orm` adds `'authz'` on every query it filters (`.accessible()`, `.within()`, `.withAccess()`, `.withFields()`); its own marks are unchanged.
