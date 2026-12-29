---
"@spinajs/orm": patch
---

`query.populate()` of a `@HasMany` declared with the option `type` fills that list class instead of throwing `Class constructor <T> cannot be invoked without 'new'`.
