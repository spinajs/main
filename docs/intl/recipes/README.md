# intl recipes

Task-first guides to `@spinajs/intl`: phrase files and the `Intl` service, plural forms, the language of the current request or job, your own phrase sources, and missing translations. HTTP language detection lives in [`@spinajs/intl-http`](../../intl-http/README.md), translated model columns in [`@spinajs/intl-orm`](../../intl-orm/README.md).

| Recipe | Use it when |
| --- | --- |
| [Translate your app into several languages](01-translate-your-app.md) | You add the first phrase files and translate messages for each user's language |
| [Show counts with the right plural form](02-plural-forms.md) | A phrase holds a number and each language has its own plural forms |
| [Translate in the language of the current request](03-translate-per-request.md) | Services, templates or jobs deep in the call stack need the caller's language |
| [Load phrases from your own source](04-load-phrases-from-your-own-source.md) | Phrases come from a translation tool export, an API or the database, or must override the files |
| [Find and handle missing translations](05-handle-missing-translations.md) | You want a coverage check before release and a default-language fallback at runtime |
