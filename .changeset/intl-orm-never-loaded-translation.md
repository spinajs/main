---
"@spinajs/intl-orm": patch
---

`Translatable.update()` of a model that was never loaded, in a non-default language, no longer upserts a translated column the caller did not set: it wrote `NULL` over the stored translation of that language (on every dialect). A translated column given in the constructor data or assigned is still written.
