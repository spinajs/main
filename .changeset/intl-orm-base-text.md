---
"@spinajs/orm": minor
"@spinajs/intl-orm": minor
---

A row marked `@Translatable()` keeps its default-language text when its language changes. `setLanguage()` and `translate()` to another language show that text again before the new translations are applied, and a translation loaded by a query, a request language or `translate()` is not an edit: `update()` and `save()` write a translated column only when the application changed it. `translate()` to the default language brings the default-language text back.

`ModelBase.snapshotColumn(name, value)` records a value as the diff baseline of one column.

A subclass of `IntlModelMiddleware` that assigns translations itself has to call the new protected `applyTranslations(model, rows)` instead of setting the properties and calling `setLanguage()`.
