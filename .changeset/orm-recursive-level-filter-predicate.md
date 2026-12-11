---
"@spinajs/orm": minor
"@spinajs/orm-sql": patch
"@spinajs/tenancy-orm": patch
---

`confinesEveryLevel(statement, model)` is exported from `@spinajs/orm`: it says whether a where statement confines every level of a recursive walk, as a condition marked as a row filter or the soft-delete or archive filter `createQuery` adds does, and a caller's where does not. The orm-sql recursive CTE compiler and the tenancy-orm confinement both read it, so the two rules can no longer drift apart. Behaviour is unchanged.
