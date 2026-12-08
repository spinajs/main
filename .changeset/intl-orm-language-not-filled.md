---
"@spinajs/intl-orm": patch
---

`Translatable.fill()` no longer takes `Language` from its input. Before, `new M(data)`, `create(data)`, `update(data)` and the model hydration of `@spinajs/orm-http` set the protected language from a `Language` key, so a request body could choose the language an `update()` wrote its `@Translate()` changes into. Only `translate()` and `setLanguage()` set it now.
