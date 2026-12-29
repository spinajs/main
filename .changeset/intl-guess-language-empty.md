---
"@spinajs/intl": patch
"@spinajs/templates": patch
---

`guessLanguage('')` returns the language of the async context or `intl.defaultLocale`, like a call without an argument. It returned the empty string.

In `@spinajs/intl-orm`, `translate('')` and a row with `setLanguage('')` now use the request's language too: an update in a non-default language saves the translation instead of overwriting the default-language text.
