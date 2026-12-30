---
"@spinajs/intl-http": minor
---

A cookie named as `intl.queryParameter` (`lang`) whose value is no language, a string of 2 to 5 characters, is ignored: the `x-<name>` header is read next, then `intl.defaultLocale` applies. It used to answer 400 on every request, although another application on the same domain may have set it. The query string and the header still answer 400 for such a value.

A subclass of `IntlHttpMiddleware` that asks whether the client chose a language compares the sources with the detected language instead of testing whether the cookie has a value: see `docs/intl-http/recipes/01-fall-back-to-accept-language.md`.
