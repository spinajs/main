---
"@spinajs/orm": patch
---

`setAlias()` on an update or a delete re-stamps the conditions already written, as the select's `setAlias()` does. A condition that stores its alias when written (`whereBetween()`, `whereNotBetween()`, `whereInSet()`, `whereStartsWith()`, `whereExactly()`, also inside a where group) kept the old alias after a later `setAlias()`, so the statement named an alias its table no longer had and the database refused it.
