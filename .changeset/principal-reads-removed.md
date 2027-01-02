---
"@spinajs/orm": minor
"@spinajs/authz-orm": minor
---

A filtered list stays out of a shared result cache as before: `.accessible()`, `.within()`, `.withAccess()` and `.withFields()` still add `'authz'` to `query.Context.principalScopes`, and `@spinajs/cache-orm` refuses such a statement.

**Breaking** for code written against an earlier build of `@spinajs/orm`: `query.Context.principalReads` and its types `PrincipalRead`, `DescribedRead` and `UndescribedRead` are gone, because no cache read them. Read `principalScopes` to learn whether a statement depends on the current user. `restrict()` of `@spinajs/authz-orm` no longer returns the statements it added.
