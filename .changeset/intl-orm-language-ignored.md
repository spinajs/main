---
'@spinajs/intl-orm': patch
---

`Translatable.Language` is declared `@Ignore()`: the language a model holds is never written as a column and is not emitted by `dehydrate()`. Before, a table with a `Language` column of its own got the model's language written into it on insert and update, and `dehydrate()` returned it.
