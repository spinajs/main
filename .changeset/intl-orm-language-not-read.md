---
'@spinajs/intl-orm': patch
---

`Translatable` no longer takes its language from a row. A table with a `Language` column of its own used to set the language of every model loaded without `translate()`, so `update()` saved `@Translate()` changes to `intl_resources` in that language instead of the base row, and `refresh()` replaced the language `translate()` had set. The column keeps its value; the model does not read it.
