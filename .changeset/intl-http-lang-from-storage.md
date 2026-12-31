---
"@spinajs/intl-http": major
---

`@Lang()` injects the language of the request, `req.storage.language`, instead of detecting it a second time. A subclass of `IntlHttpMiddleware`, or a middleware that runs after it and stores another language, now changes `@Lang()` as it changes templates, `guessLanguage()` and translated models. An application that changed nothing gets the same answers as before.

What to do:

- An application whose own middleware stores a language: `@Lang([...])` checks that language against its list and answers 400 when it is not there. Add the language to the list. An own argument that only injects `req.storage.language` can go; use `@Lang()`.
- An application whose middleware replaces an unsupported language with a fallback: `@Lang([...])` now accepts such a request with the fallback, where it answered 400. To refuse it, throw `InvalidArgument` in `detectLanguage()`.
- A subclass of `LangArgument`: the protected `LangQueryParameter` and `defaultLocale` are gone. Read `req.storage.language`, or declare the two fields with `@Config('intl.queryParameter')` and `@Config('intl.defaultLocale')`.
- An application that unregisters `IntlHttpMiddleware`: set `req.storage.language` in a middleware of its own, or `@Lang()` gives `undefined`, or 400 with a list.
