---
"@spinajs/orm-sql": patch
"@spinajs/orm": patch
---

`@spinajs/orm-sql` builds again: a merge had brought back its private `isVisibilityFilter()`, which `confinesEveryLevel()` from `@spinajs/orm` had replaced, and nothing called it. It is removed; the `confinesEveryLevel()` description now also names the soft-delete and archive filters a relation query adds.
