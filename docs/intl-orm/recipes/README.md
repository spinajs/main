# intl-orm recipes

Task-first guides to `@spinajs/intl-orm`: model columns with a value per language, reading them in the caller's language, searching and sorting on translated text, and UI phrases kept in the database. Phrase files and the `Intl` service are in the [intl recipes](../../intl/recipes/README.md), models and queries in the [orm recipes](../../orm/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Store a model's text in several languages](01-store-model-text-in-several-languages.md) | Product names, titles or page bodies in your tables need a value per language |
| [Return models in the caller's language](02-return-models-in-the-callers-language.md) | Endpoints, jobs or exports read translated models, with relations, or must keep base values |
| [Search and sort by a translated column](03-search-and-sort-by-a-translated-column.md) | A search box or an alphabetical list works on the text the user reads |
| [Let editors change UI phrases in the database](04-let-editors-change-ui-phrases-in-the-database.md) | `__()` phrases are edited in an admin panel instead of locale files |
