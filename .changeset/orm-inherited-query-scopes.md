---
"@spinajs/orm": patch
---

A query scope class that extends another keeps the parent's scopes: `createQuery()` binds the methods of the parent classes too, the most derived one winning. Before, only the methods declared on the scope's own class were bound, so an application user model whose scopes extended `UserQueryScopes` lost `whereUuid` and `whereAnything`, which `@spinajs/users` calls.
