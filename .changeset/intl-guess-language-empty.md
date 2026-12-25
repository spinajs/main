---
"@spinajs/intl": patch
"@spinajs/templates": patch
---

`guessLanguage('')` returns the language of the async context or `intl.defaultLocale`, like a call without an argument. It returned the empty string.
