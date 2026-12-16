---
"@spinajs/orm-sql": patch
"@spinajs/orm": patch
---

`@spinajs/orm-sql` builds again: the merge of #2121 brought back the private `isVisibilityFilter()` that #2280 had replaced with `confinesEveryLevel()` from `@spinajs/orm`; nothing called it. Its wording ("or a relation query") moves to `confinesEveryLevel()`'s comment.
